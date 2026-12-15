import test from "node:test";
import assert from "node:assert/strict";
import { linkSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runJanitor, proseValue } from "../bin/janitor-engine.mjs";

function sandbox(files = {}) {
  const root = mkdtempSync(join(tmpdir(), "janitor-prose-"));
  for (const [rel, data] of Object.entries(files)) {
    const abs = join(root, ...rel.split("/"));
    mkdirSync(join(abs, ".."), { recursive: true });
    writeFileSync(abs, data);
  }
  return {
    root,
    read: (rel) => readFileSync(join(root, ...rel.split("/"))),
    text: (rel) => readFileSync(join(root, ...rel.split("/")), "utf8"),
  };
}
const cfg = (...blocks) => ({ version: 1, blocks });
const ver = (extra = {}) => ({ target: "README.md", id: "rel", source: "package.json", kind: "inline-version", prefix: "Current release: ", ...extra });
const sent = (extra = {}) => ({ target: "README.md", id: "tag", source: "tagline.txt", kind: "sentence", prefix: "Tagline: ", ...extra });
const pkg = (v) => JSON.stringify({ name: "x", version: v });
const OPEN = "<!-- janitor:usage -->";
const CLOSE = "<!-- /janitor:usage -->";

const count = (extra = {}) => ({
  target: "README.md", id: "banners", source: "assets/banners", extension: ".svg",
  kind: "inline-count", prefix: "The banner directory contains ", ...extra,
});

test("inline-count: regular immediate files only, preview, suffix and idempotence", () => {
  const doc = "The banner directory contains 13 SVG files. 2026\r\n";
  const sb = sandbox({
    "README.md": doc, "assets/banners/a.svg": Buffer.from([0xff]), "assets/banners/b_B.SVG": "hello",
    "assets/banners/generate.py": "never run", "assets/banners/sub/a.svg": "", "assets/banners/.hide.svg": "",
    "assets/banners/secrets.svg": "", "assets/banners/api-key.svg": "", "assets/banners/a.svg.bak": "",
    "outside/file.svg": "",
  });
  linkSync(join(sb.root, "outside/file.svg"), join(sb.root, "assets/banners/hard.svg"));
  symlinkSync(join(sb.root, "outside"), join(sb.root, "assets/banners/linked.svg"), "junction");
  assert.equal(proseValue(doc, count()), "13");
  assert.deepEqual(runJanitor(sb.root, cfg(count())).changed, ["README.md"]);
  assert.equal(sb.text("README.md"), doc);
  runJanitor(sb.root, cfg(count()), { apply: true });
  assert.equal(sb.text("README.md"), doc.replace("13", "2"));
  assert.deepEqual(runJanitor(sb.root, cfg(count({ extension: ".SVG" }))).changed, []);
  assert.throws(() => runJanitor(sb.root, cfg(count({ source: "assets/banners/linked.svg" }))), /juncao/);
});

test("inline-count rejects ambiguous numeric tokens, unrelated fields and empty scans", () => {
  const doc = count().prefix + "0.";
  const sb = sandbox({ "README.md": doc, "assets/banners/generate.py": "" });
  assert.equal(proseValue(doc, count()), "0");
  for (const bad of ["-1", "1.2", "1,000", "1/2", "2-3", "1e3", "+1", "thirteen"]) {
    assert.throws(() => proseValue(count().prefix + bad, count()), /contagem/);
  }
  for (const extension of [undefined, null, ".1234567890123", ".", "svg", ".tar.gz", ".s/g", ".*"]) {
    assert.throws(() => runJanitor(sb.root, cfg(count({ extension }))), /extension/);
  }
  for (const rule of [ver(), sent(), { ...count(), kind: "files" }]) {
    assert.throws(() => runJanitor(sb.root, cfg({ ...rule, extension: ".svg" })), /extension/);
  }
  mkdirSync(join(sb.root, "empty"));
  for (const source of ["empty", "assets/banners"]) {
    assert.throws(() => runJanitor(sb.root, cfg(count({ source })), { apply: true }), /nenhum arquivo/);
  }
  assert.equal(sb.text("README.md"), doc);
});

test("inline-count rejects changes during backup and bounds all scanned entries", () => {
  const doc = count().prefix + "0 files.";
  const sb = sandbox({ "README.md": doc, "assets/banners/one.svg": "" });
  assert.throws(() => runJanitor(sb.root, cfg(count()), {
    apply: true,
    beforeWrite() { writeFileSync(join(sb.root, "assets/banners/two.svg"), ""); },
  }), /source changed/);
  for (let i = 0; i < 499; i++) writeFileSync(join(sb.root, "assets/banners", i + ".txt"), "");
  assert.throws(() => runJanitor(sb.root, cfg(count()), { apply: true }), /entradas demais/);
  assert.equal(sb.text("README.md"), doc);
});

test("inline-version: replaces only the version, keeps suffix, preview then apply, idempotent", () => {
  const sb = sandbox({ "README.md": "# T\n\nCurrent release: 1.0.0 (stable)\n\nfim\n", "package.json": pkg("1.2.3-rc.1") });
  const before = sb.read("README.md");
  const dry = runJanitor(sb.root, cfg(ver()));
  assert.deepEqual(dry.changed, ["README.md"]);
  assert.equal(dry.applied, false);
  assert.ok(sb.read("README.md").equals(before));
  runJanitor(sb.root, cfg(ver()), { apply: true });
  assert.equal(sb.text("README.md"), "# T\n\nCurrent release: 1.2.3-rc.1 (stable)\n\nfim\n");
  const again = runJanitor(sb.root, cfg(ver()), { apply: true });
  assert.deepEqual(again.changed, []);
});

test("inline-version: sentence period after version is a suffix, non-semver value fails", () => {
  const sb = sandbox({ "README.md": "Current release: 1.0.0.\n", "package.json": pkg("2.0.0") });
  runJanitor(sb.root, cfg(ver()), { apply: true });
  assert.equal(sb.text("README.md"), "Current release: 2.0.0.\n");
  const bad = sandbox({ "README.md": "Current release: 1.0.0\n", "package.json": pkg("2.0") });
  assert.throws(() => runJanitor(bad.root, cfg(ver())), /semver/);
  const noVer = sandbox({ "README.md": "Current release: soon\n", "package.json": pkg("2.0.0") });
  assert.throws(() => runJanitor(noVer.root, cfg(ver())), /semver/);
});

test("prerelease metadata preserves punctuation and invalid numeric fields are rejected", () => {
  assert.equal(proseValue("Current release: 1.0.0-beta.2+build.011.", ver()), "1.0.0-beta.2+build.011");
  for (const bad of ["1.0.0-alpha..1", "01.0.0", "1.0.0-01", "1.0.0+build."]) {
    const sb = sandbox({ "README.md": "Current release: 1.0.0\n", "package.json": pkg(bad) });
    assert.throws(() => runJanitor(sb.root, cfg(ver())), /semver/);
  }
});

test("sentence: replaces rest of line; CRLF and BOM preserved", () => {
  const sb = sandbox({ "tagline.txt": "Nova frase aqui\n" });
  writeFileSync(join(sb.root, "README.md"), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("# T\r\nTagline: velha\r\nfim\r\n")]));
  runJanitor(sb.root, cfg(sent()), { apply: true });
  const out = sb.read("README.md");
  assert.deepEqual([...out.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  assert.equal(out.subarray(3).toString("utf8"), "# T\r\nTagline: Nova frase aqui\r\nfim\r\n");
  assert.deepEqual(runJanitor(sb.root, cfg(sent())).changed, []);
});

test("sentence source: multi-line, markup and empty are refused", () => {
  const doc = "Tagline: velha\n";
  for (const [src, re] of [["a\nb\n", /uma so linha/], ["<b>x</b>", /perigosa/], ["use `x`", /perigosa/], ["a <!-- janitor:x -->", /perigosa|marcador/], ["", /vazio/], ["[a](http://x)", /perigosa/]]) {
    const sb = sandbox({ "README.md": doc, "tagline.txt": src });
    assert.throws(() => runJanitor(sb.root, cfg(sent())), re, JSON.stringify(src));
  }
});

test("prose and marked blocks coexist in the same target", () => {
  const sb = sandbox({
    "README.md": `Current release: 1.0.0\n${OPEN}\nvelho\n${CLOSE}\nTagline: velha\n`,
    "package.json": pkg("1.1.0"),
    "tagline.txt": "nova",
    "docs/usage.md": "uso novo\n",
  });
  const marked = { target: "README.md", id: "usage", source: "docs/usage.md", kind: "copy" };
  const r = runJanitor(sb.root, cfg(ver(), marked, sent()), { apply: true });
  assert.equal(r.applied, true);
  assert.equal(sb.text("README.md"), `Current release: 1.1.0\n${OPEN}\nuso novo\n${CLOSE}\nTagline: nova\n`);
  assert.deepEqual(runJanitor(sb.root, cfg(ver(), marked, sent())).changed, []);
});

test("ambiguity: zero or multiple eligible occurrences fail", () => {
  const none = sandbox({ "README.md": "nada\n", "package.json": pkg("1.0.0") });
  assert.throws(() => runJanitor(none.root, cfg(ver())), /nao encontrado/);
  const two = sandbox({ "README.md": "Current release: 1.0.0\nCurrent release: 1.0.0\n", "package.json": pkg("1.1.0") });
  assert.throws(() => runJanitor(two.root, cfg(ver())), /ambiguo/);
  assert.equal(two.text("README.md"), "Current release: 1.0.0\nCurrent release: 1.0.0\n");
});

test("excluded regions are never touched: fence, comment, frontmatter, changelog, generated", () => {
  const doc = [
    "---",
    "Current release: 0.0.1",
    "---",
    "```",
    "Current release: 0.0.2",
    "```",
    "<!--",
    "Current release: 0.0.3",
    "-->",
    "## Changelog",
    "Current release: 0.0.4",
    "## Uso",
    OPEN,
    "Current release: 0.0.5",
    CLOSE,
    "Current release: 1.0.0",
    "",
  ].join("\n");
  const sb = sandbox({ "README.md": doc, "package.json": pkg("9.9.9"), "docs/usage.md": "Current release: 0.0.5" });
  const marked = { target: "README.md", id: "usage", source: "docs/usage.md", kind: "copy" };
  runJanitor(sb.root, cfg(ver(), marked), { apply: true });
  assert.equal(sb.text("README.md"), doc.replace("Current release: 1.0.0", "Current release: 9.9.9"));
  assert.equal(proseValue(doc, ver()), "1.0.0");
});

test("only occurrence in an excluded region means not found", () => {
  const sb = sandbox({ "README.md": "```\nCurrent release: 1.0.0\n```\n", "package.json": pkg("2.0.0") });
  assert.throws(() => runJanitor(sb.root, cfg(ver())), /nao encontrado/);
});

test("proseValue returns only the governed value", () => {
  assert.equal(proseValue("x\nCurrent release: 3.4.5 (beta)\n", ver()), "3.4.5");
  assert.equal(proseValue("x\nTagline: uma frase.\r\n", sent()), "uma frase.");
  assert.throws(() => proseValue("sem nada", sent()), /nao encontrado/);
});

test("config: short prefix, missing prefix, prefix on normal kind, regex-like, overlap, bad target/source", () => {
  const sb = sandbox({ "README.md": "Current release: 1.0.0\n", "package.json": pkg("1.0.0"), "tagline.txt": "a" });
  assert.throws(() => runJanitor(sb.root, cfg(ver({ prefix: "Rel: " }))), /prefix curto/);
  assert.throws(() => runJanitor(sb.root, cfg(ver({ prefix: undefined }))), /prefix/);
  assert.throws(() => runJanitor(sb.root, cfg({ target: "README.md", id: "u", source: "tagline.txt", kind: "copy", prefix: "Current release: " })), /prefix so vale/);
  assert.throws(() => runJanitor(sb.root, cfg(ver({ prefix: "# Current release: " }))), /titulo|cerca|prefix/);
  assert.throws(() => runJanitor(sb.root, cfg(ver(), sent({ id: "o", source: "tagline.txt", prefix: "Current release: 1" }))), /sobrepostos/);
  assert.throws(() => runJanitor(sb.root, cfg(ver({ target: "CHANGELOG.md" }))), /changelog/);
  assert.throws(() => runJanitor(sb.root, cfg(ver({ target: "README.txt" }))), /\.md/);
  assert.throws(() => runJanitor(sb.root, cfg(ver({ source: "other.json" }))), /package\.json/);
  assert.throws(() => runJanitor(sb.root, cfg(sent({ source: "tagline.json" }))), /\.txt ou \.md/);
});

test("source change during backup is detected for prose blocks", () => {
  const sb = sandbox({ "README.md": "Current release: 1.0.0\n", "package.json": pkg("1.1.0") });
  assert.throws(() => runJanitor(sb.root, cfg(ver()), {
    apply: true,
    beforeWrite() { writeFileSync(join(sb.root, "package.json"), pkg("1.2.0")); },
  }), /source changed/);
  assert.equal(sb.text("README.md"), "Current release: 1.0.0\n");
});

test("batch: prose in two docs applied together; one failure writes nothing", () => {
  const sb = sandbox({ "README.md": "Current release: 1.0.0\n", "docs/a.md": "Current release: 1.0.0\n", "package.json": pkg("1.5.0") });
  const a = ver({ id: "a", target: "docs/a.md" });
  runJanitor(sb.root, cfg(ver(), a), { apply: true });
  assert.equal(sb.text("README.md"), "Current release: 1.5.0\n");
  assert.equal(sb.text("docs/a.md"), "Current release: 1.5.0\n");
  const sb2 = sandbox({ "README.md": "Current release: 1.0.0\n", "docs/a.md": "sem linha\n", "package.json": pkg("1.5.0") });
  assert.throws(() => runJanitor(sb2.root, cfg(ver(), ver({ id: "a", target: "docs/a.md" })), { apply: true }), /nao encontrado/);
  assert.equal(sb2.text("README.md"), "Current release: 1.0.0\n");
});

test("malformed janitor marker near prose fails instead of guessing", () => {
  const sb = sandbox({ "README.md": "<!-- janitor:x\nCurrent release: 1.0.0\n", "package.json": pkg("1.1.0") });
  assert.throws(() => runJanitor(sb.root, cfg(ver())), /malformado/);
});
