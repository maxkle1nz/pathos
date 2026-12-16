import test from "node:test";
import assert from "node:assert/strict";
import { applyProposal } from "../bin/specialist-proposal.mjs";

const pair = (before, after) => JSON.stringify({ before, after });

test("preserves CRLF, padding, escaped quotes, astral characters and literal dollar signs", () => {
  const answer = JSON.stringify({ after: "$& $$ $1 🎯", before: 'a".*' });
  assert.equal(applyProposal('  a".*\r\n ', answer), "  $& $$ $1 🎯\r\n ");
});

test("rejects malformed, duplicate, extra, non-string and unsafe fields", () => {
  for (const answer of [
    "null", "[]", "bad", '{"before":"a","after":"b","extra":1}',
    '{"before":1,"be\\u0066ore":"a","after":"b"}',
    '{"after":"b","before":"a","after":"c"}', '{"before":"a","after":2}',
    pair("a", "\ud800"), pair("a", "\0"), pair("a", " "), pair("", "b"),
  ]) assert.throws(() => applyProposal("a", answer));
});

test("rejects missing, overlapping, repeated or unchanged anchors", () => {
  for (const source of ["b", "aaa", "aa aa"]) {
    assert.throws(() => applyProposal(source, pair("aa", "b")));
  }
  assert.throws(() => applyProposal("a", pair("a", "a")));
});

test("checks source, response and combined output in UTF-8 bytes", () => {
  const source = "é".repeat(4095) + "xy";
  assert.equal(applyProposal(source, pair("xy", "é")), "é".repeat(4096));
  assert.throws(() => applyProposal(source + "z", pair("xyz", "w")));
  assert.throws(() => applyProposal(source, pair("x", "é")));
  assert.throws(() => applyProposal("x", " ".repeat(8192) + pair("x", "y")));
  assert.throws(() => applyProposal("\udfffxy", pair("xy", "z")));
  assert.throws(() => applyProposal("sk-x", pair("x", "a".repeat(20))));
});
