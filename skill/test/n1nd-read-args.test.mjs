import test from "node:test";
import assert from "node:assert/strict";
import { readPromptIndex } from "../bin/n1nd-read-args.mjs";

test("codex read-only shapes return the prompt index", () => {
  assert.equal(readPromptIndex("codex", ["exec", "-m", "gpt-x", "Conte linhas"]), 3);
  assert.equal(readPromptIndex("codex", ["exec", "--model", "gpt-x", "-s", "read-only", "Conte"]), 5);
  assert.equal(readPromptIndex("codex", ["exec", "-m", "gpt-x", "--sandbox", "read-only", "- a\n- b"]), 5);
  assert.equal(readPromptIndex("codex", ["exec", "-m", "gpt-x", "* a\n* b"]), 3);
});

test("claude read-only shapes accept the prompt before or after flags", () => {
  assert.equal(readPromptIndex("claude", ["-p", "--model", "sonnet", "Conte"]), 3);
  assert.equal(readPromptIndex("claude", ["--print", "Conte", "--model", "sonnet"]), 1);
  assert.equal(readPromptIndex("claude", ["-p", "--model", "m1", "--permission-mode", "plan", "- a\n- b"]), 5);
});

test("unsafe, unknown, duplicated or incomplete shapes return -1", () => {
  const no = (t, a) => assert.equal(readPromptIndex(t, a), -1, JSON.stringify([t, a]));
  no("codex", ["exec", "-m", "m", "-s", "workspace-write", "x"]);
  no("codex", ["exec", "-m", "m", "--json", "x"]);
  no("codex", ["exec", "-m", "m", "-C", "d", "x"]);
  no("codex", ["exec", "-m", "m", "--cd", "d", "x"]);
  no("codex", ["exec", "-m", "m", "-p", "prof", "x"]);
  no("codex", ["exec", "-m", "m", "-c", "k=v", "x"]);
  no("codex", ["exec", "-m", "m", "-", "x"]);
  no("codex", ["exec", "--model=m", "x"]);
  no("codex", ["exec", "-m", "m", "-m", "n", "x"]);
  no("codex", ["exec", "-m", "m", "x", "y"]);
  no("codex", ["exec", "x", "-m", "m"]);
  no("codex", ["exec", "-m", "m"]);
  no("codex", ["exec", "resume", "-m", "m", "x"]);
  no("codex", ["exec", "-m", "m", "-s", "read-only", "-s", "read-only", "x"]);
  no("codex", ["-m", "m", "x"]);
  no("claude", ["--model", "m", "x"]);
  no("claude", ["-p", "--model", "m", "--permission-mode", "acceptEdits", "x"]);
  no("claude", ["-p", "-p", "--model", "m", "x"]);
  no("claude", ["-p", "--model", "m", "--output-format", "json", "x"]);
  no("claude", ["-p", "--model=m", "x"]);
  no("claude", ["-p", "--model", "m", "-c", "x"]);
  no("claude", ["-p", "--model", "m", "--resume", "x"]);
  no("claude", ["-p", "--model", "m", "--add-dir", "d", "x"]);
  no("claude", ["-p", "--model", "bad id", "x"]);
  no("claude", ["-p", "--model", "m", "-x"]);
  no("other", ["-p", "--model", "m", "x"]);
  no("claude", "nope");
});
