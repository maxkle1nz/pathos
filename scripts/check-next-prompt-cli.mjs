import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../skill/bin/pathos.mjs", import.meta.url));
const home = mkdtempSync(join(tmpdir(), "pathos-next-prompt-test-"));
const input = {
  messages: [
    { role: "user", content: "Continue o ensaio." },
    { role: "assistant", content: "O próximo caso depende da regra aprovada." },
  ],
};

function call(args, data) {
  return spawnSync(process.execPath, [cli, ...args], {
    windowsHide: true,
    env: { ...process.env, PATHOS_MEMORY_HOME: home },
    input: data === undefined ? undefined : JSON.stringify(data),
    encoding: "utf8",
  });
}

function json(args, data) {
  const result = call(args, data);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

try {
  json(["memory", "init", "next-prompt-fixture"]);
  const record = {
    id: "scope-rule", kind: "decision", state: "approved", origin: "fixture",
    scope: "pilot/windows", title: "Use the isolated fixture.", detail: "Keep the public service untouched.",
  };
  const first = json(["memory", "record", "--file", "-"], record);
  const args = ["next-prompt", "--file", "-", "--mission", "pilot/windows", "--memory-ids", "scope-rule"];
  const preview = json(args, input);
  assert.match(preview.hash, /^[a-f0-9]{64}$/);
  const context = JSON.parse(preview.payload.messages[1].content);
  assert.equal(context.memory.length, 1);
  assert.match(context.memory[0].text, /Keep the public service untouched/);
  assert.notEqual(json(["next-prompt", "--file", "-"], input).hash, preview.hash);
  assert.equal(call(args.map(arg => arg === "pilot/windows" ? "pilot/mac" : arg), input).status, 1);
  assert.equal(call(args, { ...input, memory: [] }).status, 1);

  const second = json(["memory", "record", "--file", "-"], {
    ...record, title: "Use the new isolated fixture.", parents: [first.revision],
  });
  assert.notEqual(json(args, input).hash, preview.hash);
  const stale = call([...args, "--send-reviewed", preview.hash], input);
  assert.equal(stale.status, 1);
  assert.match(stale.stderr, /hash|review/i);
  json(["memory", "record", "--file", "-"], {
    ...record, title: "A competing fixture.", parents: [first.revision],
  });
  assert.notEqual(first.revision, second.revision);
  assert.match(call(args, input).stderr, /conflicted/i);
  console.log("PASS Next Prompt CLI: scoped preview, wrong scope, stale receipt and conflicting revisions");
} finally {
  rmSync(home, { recursive: true, force: true });
}
