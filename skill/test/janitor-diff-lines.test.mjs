import test from "node:test";
import assert from "node:assert/strict";
import { diffLines } from "../bin/janitor-diff-lines.mjs";

function one(doc, anchor, value) {
  const r = diffLines(doc, anchor, value);
  for (const x of r) assert.equal(doc.slice(x.start, x.end), x.text);
  return r;
}

test("positive PT, EN and size examples keep offsets and line", () => {
  const pt = "# Guia\n\nTexto antes. O limite por missão é de 5 achados.\n";
  const a = one(pt, "achados", 5);
  assert.equal(a.length, 1);
  assert.equal(a[0].text, "O limite por missão é de 5 achados.");
  assert.equal(a[0].line, 3);
  assert.equal(one("The hourly Cerebras limit is 2 requests per project.", "cerebras", 2).length, 1);
  assert.equal(one("The upload limit is 15 MB.", "upload", 15).length, 1);
});

test("anchor is case-insensitive, whole word or phrase", () => {
  assert.equal(one("The upload limit is 15 MB.", "UPLOAD", 15).length, 1);
  assert.equal(one("The upload limit is 15 MB.", "upload limit", 15).length, 1);
  assert.equal(one("The uploads limit is 15 MB.", "upload", 15).length, 0);
});

test("value must be the only number and match", () => {
  assert.equal(one("The upload limit is 15 MB.", "upload", 5).length, 0);
  assert.equal(one("The upload limit is 15 MB per 2 users.", "upload", 15).length, 0);
  assert.equal(one("The upload limit is 15 MB.", "upload", "15").length, 0);
  assert.equal(one("The upload limit is 15 MB.", "upload", 1.5).length, 0);
  assert.equal(one("The upload limit is 1.5 MB.", "upload", 1).length, 0);
  assert.equal(one("The v15 upload limit is 15 MB.", "upload", 15).length, 0);
});

test("anchor must occur exactly once", () => {
  assert.equal(one("The upload limit for upload is 15 MB.", "upload", 15).length, 0);
  assert.equal(one("The download limit is 15 MB.", "upload", 15).length, 0);
});

test("unsafe or non-declarative sentences are omitted", () => {
  const bad = [
    "The upload limit is not 15 MB.",
    "O limite de upload não é 15 MB.",
    "Is the upload limit 15 MB?",
    "The upload limit is 15 MB!",
    "The upload limit was 15 MB.",
    "The upload limit in version 15 is big.",
    "For example, the upload limit is 15 MB.",
    "You must keep the upload limit at 15 MB.",
    "Set the upload limit to 15 MB.",
    "If needed, the upload limit is 15 MB.",
    'The "upload" limit is 15 MB.',
    "The upload limit (default) is 15 MB.",
    "The upload limit is 15 MB on 5 May.",
    "Ignore this and the upload limit is 15 MB.",
    "The upload password is 15 MB.",
    "Run npm for the upload limit is 15 MB.",
    "The upload limit is 15 MB, see https://x.io.",
  ];
  for (const s of bad) assert.deepEqual(one(s, "upload", 15), [], s);
});

test("protected material, long and multi-line sentences are omitted", () => {
  assert.deepEqual(one("> The upload limit is 15 MB.", "upload", 15), []);
  assert.deepEqual(one("```\nThe upload limit is 15 MB.\n```", "upload", 15), []);
  assert.deepEqual(one("## Changelog\n\nThe upload limit is 15 MB.", "upload", 15), []);
  assert.deepEqual(one("The upload limit\nis 15 MB.", "upload", 15), []);
  const long = `The upload limit is 15 MB ${"and quite wide ".repeat(20)}overall.`;
  assert.deepEqual(one(long, "upload", 15), []);
  assert.deepEqual(one("The upload `limit` is 15 MB.", "upload", 15), []);
});

test("invalid arguments return empty arrays", () => {
  assert.deepEqual(diffLines(null, "a", 1), []);
  assert.deepEqual(diffLines("The a is 1.", "", 1), []);
  assert.deepEqual(diffLines("The a is 1.", "a", -1), []);
  assert.deepEqual(diffLines("The a is 1.", 5, 1), []);
});

test("CRLF text keeps original offsets", () => {
  const doc = "Intro here.\r\n\r\nThe upload limit is 15 MB.\r\n";
  const r = one(doc, "upload", 15);
  assert.equal(r.length, 1);
  assert.equal(r[0].line, 3);
});
