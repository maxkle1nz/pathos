import test from "node:test";
import assert from "node:assert/strict";
import { readPromptIndex, readArgReason } from "../bin/n1nd-read-args.mjs";

const base = ["-p", "--model", "m", "--permission-mode", "plan"];
const T = ["--max-turns", "3", "Conte"];

test("claude accepts --tools Read[,Glob,Grep] with explicit plan and an unambiguous delimiter", () => {
  const ok = (a, i) => assert.equal(readPromptIndex("claude", a), i, JSON.stringify(a));
  ok([...base, "--tools", "Read", ...T], 9);
  ok([...base, "--tools", "Read,Glob,Grep", ...T], 9);
  ok([...base, "--tools", "Grep,Read", ...T], 9);
  ok([...base, "--tools", "Glob,Read", ...T], 9);
  ok([...base, "Conte", "--tools", "Read,Grep"], 5);
  ok(["--tools", "Read", "--model", "m", "-p", "--permission-mode", "plan", "Conte"], 7);
  ok(["-p", "--model", "m", "--tools", "Read", "--permission-mode", "plan", "- a\n- b"], 7);
});

test("--tools keeps every current refusal", () => {
  const no = (a, t = "claude") => assert.equal(readPromptIndex(t, a), -1, JSON.stringify([t, a]));
  for (const v of ["", "Conte", "Glob,Grep", "Glob", "Read,Read", "Read,Glob,Read", "read", "Read, Glob",
    "Read,", ",Read", "Read,Bash", "default", "Read,Glob,Grep,Read", "Read Glob"]) {
    no([...base, "--tools", v, ...T]);
  }
  no([...base, "--tools=Read", ...T]);
  no([...base, "--tools", "Read", "--tools", "Read", ...T]);
  no([...base, "--tools", "Read", "--allowedTools", "Read", ...T]);
  no([...base, "--allowedTools", "Read", ...T]);
  no([...base, "--allowed-tools", "Read", ...T]);
  no([...base, "--disallowedTools", "Bash", ...T]);
  no([...base, "--disallowed-tools", "Bash", ...T]);
  no([...base, "--tools", "Read", "--disallowedTools", "Bash", ...T]);
  no([...base, "--tools"]);
  no(["-p", "--model", "m", "--tools", "Read", ...T]); // no explicit plan
  no(["-p", "--model", "m", "--permission-mode", "default", "--tools", "Read", ...T]);
  no([...base, "--tools", "Read", "--max-turns", "3"]); // no request
  no([...base, "--tools", "Read", "--bogus", "Conte"]);
  no(["exec", "-m", "m", "-s", "read-only", "--tools", "Read", ...T], "codex");
});

test("variadic ambiguity: request right after the list is refused", () => {
  assert.equal(readPromptIndex("claude", [...base, "--tools", "Read", "Conte"]), -1);
  assert.equal(readArgReason("claude", [...base, "--tools", "Read", "Conte"]), "tools");
  assert.equal(readPromptIndex("claude", [...base, "--tools", "Read", "- a\n- b"]), -1);
  assert.equal(readPromptIndex("claude", [...base, "--tools", "Read", "- a\n- b", "--model", "n"]), -1);
});

test("reasons stay fixed categories", () => {
  assert.equal(readArgReason("claude", [...base, "--tools", "Glob", ...T]), "tools");
  assert.equal(readArgReason("claude", ["-p", "--model", "m", "--tools", "Read", ...T]), "permissions");
  assert.equal(readArgReason("claude", [...base, "--allowedTools", "Read", ...T]), "tools");
});
