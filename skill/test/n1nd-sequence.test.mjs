import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

test("direct sequences require verified action, path and bytes within one catalog", () => {
  const home = mkdtempSync(join(tmpdir(), "n1nd-sequence-"));
  // stats --all excludes lab catalogs. Simulate work in a private metrics home.
  const env = { ...process.env, HOME: home, USERPROFILE: home, PATHOS_MEMORY_HOME: join(home, "state"),
    PATHOS_N1ND_METRICS: "1", PATHOS_N1ND_REPORTS: "0", PATHOS_N1ND_ORIGIN: "work" };
  const first = mkdtempSync(join(home, "first-"));
  const second = mkdtempSync(join(home, "second-"));
  for (const cwd of [first, second]) {
    for (const name of ["app.py", "copy.py"]) writeFileSync(join(cwd, name), "x = 1");
  }
  function run(cwd, client, module, args, event) {
    const file = fileURLToPath(new URL("../bin/" + module + ".mjs", import.meta.url));
    const result = spawnSync(process.execPath, [file, ...args], {
      cwd, env: { ...env, PATHOS_N1ND_CLIENT: client }, encoding: "utf8", windowsHide: true,
      input: JSON.stringify(event)
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  }
  const cli = (cwd, client, ...args) => run(cwd, client, "pathos", ["n1nd", "--client", client, ...args]);
  let id = 0;
  function ask(client, request = "Review progress", cwd = first) {
    const session_id = "session-" + ++id;
    const send = (command, output) => run(cwd, client, "n1nd-post", [client], {
      cwd, session_id, turn_id: "turn", tool_use_id: "tool-" + ++id, hook_event_name: "PostToolUse",
      tool_name: "Bash", tool_input: { command },
      tool_response: client === "codex" ? output : { stdout: output, stderr: "", interrupted: false }
    });
    const advice = cli(cwd, client, "advise", request);
    assert.equal(JSON.parse(advice).choice, "direct");
    send(`pathos n1nd --client ${client} advise "${request}"`, advice);
    return send;
  }
  function check(linked, repeats, crossClientGroups, conflicts, ...args) {
    const stats = JSON.parse(cli(first, "codex", "stats", ...args));
    assert.deepEqual(stats.sequenceEvidence, { linked, repeats, crossClientGroups, conflicts });
  }

  const read = "Get-Content -Raw app.py";
  const initial = ask("codex");
  initial(read, "x = 9");
  check(0, 0, 0, 0);
  initial(read, "x = 1");
  initial(read, "x = 1");
  check(1, 0, 0, 0);
  ask("codex")(read, "x = 1");
  check(2, 1, 0, 0);
  ask("claude")(read, "x = 1");
  check(3, 2, 1, 0);
  ask("codex")("Get-Content -Raw copy.py", "x = 1");
  check(4, 2, 1, 1);
  writeFileSync(join(first, "app.py"), "x = 2");
  ask("codex")(read, "x = 2");
  check(5, 2, 1, 1);

  const other = "Outline next work";
  ask("codex", other)(read, "x = 2");
  check(6, 2, 1, 1);
  ask("codex", other)("(Get-FileHash app.py).Hash", createHash("sha256").update("x = 2").digest("hex"));
  check(7, 2, 1, 2);
  ask("claude", "Review progress", second)(read, "x = 1");
  check(7, 2, 1, 2);
  check(8, 2, 1, 2, "--all");
});
