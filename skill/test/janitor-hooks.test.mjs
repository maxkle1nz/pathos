import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

test("JANITOR refreshes enabled projects from client events and ignores others", () => {
  const home = mkdtempSync(join(tmpdir(), "janitor-hooks-"));
  const cwd = join(home, "project");
  mkdirSync(join(cwd, ".pathos"), { recursive: true });
  const env = { ...process.env, HOME: home, USERPROFILE: home, PATHOS_JANITOR_HOME: join(home, "state"),
    PATHOS_HOME: join(home, "private"), PATHOS_HEADLIGHT_SWEEP: "0", PATHOS_USAGE_LINE: "0" };
  const source = join(cwd, "usage.txt"), doc = join(cwd, "README.md");
  const document = line => ["Manual", "<!-- janitor:example -->", line, "<!-- /janitor:example -->", ""].join("\r\n");
  writeFileSync(doc, document("old"));
  writeFileSync(source, "first\n");
  writeFileSync(join(cwd, ".pathos", "janitor.json"), JSON.stringify({ version: 1,
    blocks: [{ target: "README.md", id: "example", kind: "copy", source: "usage.txt" }] }));
  function run(module, args, event) {
    const entry = fileURLToPath(new URL("../bin/" + module + ".mjs", import.meta.url));
    const { status, stderr, stdout } = spawnSync(process.execPath, [entry, ...args], {
      cwd, env, windowsHide: true, timeout: 10000, encoding: "utf8",
      input: event ? JSON.stringify({ cwd, hook_event_name: event }) : ""
    });
    assert.equal(status, 0, stderr || stdout);
    return stdout;
  }
  const cli = command => run("pathos", ["janitor", command]);
  const check = line => assert.equal(readFileSync(doc, "utf8"), document(line));
  run("memory-hook", ["codex"], "Stop");
  check("old");
  cli("enable");
  check("first");
  for (const client of ["codex", "claude", "antigravity", "hermes"]) {
    writeFileSync(source, client + "\n");
    if (client === "hermes") JSON.parse(run("n1nd-hermes", [], "pre_llm_call"));
    else run("memory-hook", [client], "Stop");
    check(client);
    cli("check");
  }
  writeFileSync(source, "skipped\n");
  run("memory-hook", ["codex"], "SubagentStop");
  check("hermes");
  run("memory-hook", ["codex"], "UserPromptSubmit");
  check("skipped");
  cli("disable");
  writeFileSync(source, "disabled\n");
  run("memory-hook", ["claude"], "Stop");
  check("skipped");
});
