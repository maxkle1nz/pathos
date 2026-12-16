import test from "node:test";
import assert from "node:assert/strict";
import { readPromptIndex, readArgReason, READ_ARG_REASONS } from "../bin/n1nd-read-args.mjs";

test("claude accepts --autocompact 150000 and --max-turns as independent optional flags", () => {
  const ok = (a, i) => assert.equal(readPromptIndex("claude", a), i, JSON.stringify(a));
  ok(["-p", "--model", "m", "--autocompact", "150000", "Conte"], 5);
  ok(["-p", "--model", "m", "--max-turns", "5", "Conte"], 5);
  ok(["-p", "--model", "m", "--max-turns", "1000", "Conte"], 5);
  ok(["-p", "--model", "m", "--max-turns", "1", "--autocompact", "150000", "Conte"], 7);
  ok(["--autocompact", "150000", "-p", "--model", "m", "Conte"], 5);
  ok(["-p", "Conte", "--model", "m", "--max-turns", "7"], 1);
  ok(["-p", "--model", "m", "--permission-mode", "plan", "--autocompact", "150000", "--max-turns", "9", "- a\n- b"], 9);
});

test("autocompact and max-turns reject invalid, repeated or foreign shapes", () => {
  const no = (t, a) => assert.equal(readPromptIndex(t, a), -1, JSON.stringify([t, a]));
  no("claude", ["-p", "--model", "m", "--autocompact", "100000", "x"]);
  no("claude", ["-p", "--model", "m", "--autocompact", "x"]);
  no("claude", ["-p", "--model", "m", "--autocompact", "150000", "--autocompact", "150000", "x"]);
  no("claude", ["-p", "--model", "m", "--autocompact=150000", "x"]);
  no("claude", ["-p", "--model", "m", "--max-turns", "0", "x"]);
  no("claude", ["-p", "--model", "m", "--max-turns", "1001", "x"]);
  no("claude", ["-p", "--model", "m", "--max-turns", "-3", "x"]);
  no("claude", ["-p", "--model", "m", "--max-turns", "05", "x"]);
  no("claude", ["-p", "--model", "m", "--max-turns", "1.5", "x"]);
  no("claude", ["-p", "--model", "m", "--max-turns", "10000", "x"]);
  no("claude", ["-p", "--model", "m", "--max-turns", "3", "--max-turns", "4", "x"]);
  no("claude", ["-p", "--model", "m", "--max-turns", "x"]);
  no("claude", ["-p", "--model", "m", "--max-turns"]);
  no("codex", ["exec", "-m", "m", "--max-turns", "3", "x"]);
  no("codex", ["exec", "-m", "m", "--autocompact", "150000", "x"]);
});

test("a flag argument is never taken as the request", () => {
  assert.equal(readPromptIndex("claude", ["-p", "--model", "m", "--max-turns", "5"]), -1);
  assert.equal(readPromptIndex("claude", ["-p", "--model", "m", "--autocompact", "150000"]), -1);
});

test("readArgReason returns only a fixed category", () => {
  const r = (t, a) => readArgReason(t, a);
  assert.equal(r("claude", ["-p", "--model", "m", "--output-format", "json", "x"]), "output");
  assert.equal(r("codex", ["exec", "-m", "m", "--json", "x"]), "output");
  assert.equal(r("codex", ["exec", "-m", "m", "-C", "d", "x"]), "workspace");
  assert.equal(r("claude", ["-p", "--model", "m", "--add-dir", "d", "x"]), "workspace");
  assert.equal(r("codex", ["exec", "-m", "m", "-s", "workspace-write", "x"]), "permissions");
  assert.equal(r("claude", ["-p", "--model", "m", "--permission-mode", "acceptEdits", "x"]), "permissions");
  assert.equal(r("claude", ["-p", "--model", "m", "--dangerously-skip-permissions", "x"]), "permissions");
  assert.equal(r("codex", ["exec", "-m", "m", "-p", "prof", "x"]), "profile");
  assert.equal(r("codex", ["exec", "-m", "m", "-c", "k=v", "x"]), "profile");
  assert.equal(r("claude", ["-p", "--model", "m", "-c", "x"]), "resume");
  assert.equal(r("claude", ["-p", "--model", "m", "--resume", "x"]), "resume");
  assert.equal(r("codex", ["exec", "resume", "-m", "m", "x"]), "resume");
  assert.equal(r("claude", ["-p", "--model", "m", "--allowedTools", "Bash", "x"]), "tools");
  assert.equal(r("claude", ["-p", "--model", "bad id", "x"]), "model");
  assert.equal(r("claude", ["-p", "--model=m", "x"]), "model");
  assert.equal(r("codex", ["exec", "-m", "m", "-m", "n", "x"]), "model");
  assert.equal(r("claude", ["-p", "--model", "m", "--max-turns", "1001", "x"]), "limits");
  assert.equal(r("claude", ["-p", "--model", "m", "--autocompact", "1", "x"]), "limits");
  assert.equal(r("claude", ["-p", "--model", "m", "--max-turns", "2", "--max-turns", "2", "x"]), "limits");
  assert.equal(r("codex", ["exec", "-m", "m", "x", "y"]), "syntax");
  assert.equal(r("claude", ["-p", "-p", "--model", "m", "x"]), "syntax");
  assert.equal(r("claude", "nope"), "syntax");
  assert.equal(r("claude", ["-p", "--model", "m"]), "syntax");
  assert.equal(r("claude", ["-p", "--model", "m", "-x"]), "other");
  assert.equal(r("other", ["-p", "--model", "m", "x"]), "other");
  assert.equal(r("claude", ["-p", "--model", "m", "x"]), "other"); // accepted: nothing to diagnose
});

test("readArgReason never leaks values, paths or text", () => {
  const secret = "X:/fixture/secreto/segredo.txt";
  const samples = [
    ["-p", "--model", secret, "x"],
    ["-p", "--model", "m", "--add-dir", secret, "x"],
    ["-p", "--model", "m", `--output-format=${secret}`, "x"],
    ["-p", "--model", "m", `--${secret}`, "x"],
    ["exec", "-m", "m", secret, secret],
  ];
  for (const tool of ["claude", "codex"]) {
    for (const a of samples) {
      const out = readArgReason(tool, a);
      assert.ok(READ_ARG_REASONS.includes(out), out);
      assert.ok(!out.includes("secreto"));
    }
  }
  assert.equal(readArgReason("claude", [{}, null]), "syntax");
});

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

import { injectGuardBlock, buildResumeArgs } from "../bin/pool.mjs";
test("guard targets the actual request and resume retains the autocompact value",()=>{
 for(const prompt of ["Review notes","- Count lines in a.py\n- Explain guide.md"]){
  const args=["-p",prompt,"--model","offline","--permission-mode","plan","--autocompact","150000","--max-turns","9"];
  const g=injectGuardBlock("claude",args);
  assert.equal(g.injected,true);
  assert.ok(g.args[1].startsWith(prompt+"\n\n---"));
  assert.deepEqual(g.args.slice(2),args.slice(2));
  const resumed=buildResumeArgs("claude",args,"sid","continue");
  assert.equal(resumed.args[resumed.args.indexOf("--autocompact")+1],"150000");
  assert.ok(!resumed.args.includes(prompt));
 }
});

test("Claude effort stays separate from prompt, guard and handoff (fnd-172)",async()=>{
 const {injectMissionRestartArgs}=await import("../bin/pool.mjs");
 for(const flags of [["--effort","medium"],["--effort=medium"]]){
  for(const args of [["-p","review","--model","test",...flags],["-p",...flags,"review"]]){
   const i=args.indexOf("review");
   for(const out of [injectGuardBlock("claude",args).args,injectMissionRestartArgs("claude",args,"notes")]){
    assert.ok(out[i].startsWith("review\n\n---"));
    assert.deepEqual(out.filter((_,j)=>j!==i),args.filter((_,j)=>j!==i));
   }
   const resumed=buildResumeArgs("claude",args,"sid","continue").args;
   assert.deepEqual(resumed.slice(resumed.indexOf(flags[0]),resumed.indexOf(flags[0])+flags.length),flags);
  }
 }
});
