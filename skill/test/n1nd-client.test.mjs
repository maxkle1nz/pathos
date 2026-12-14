import test from "node:test";
import assert from "node:assert/strict";
import { metricClient } from "../bin/n1nd-metrics.mjs";

test("manual and inline CLI calls can use alternate runtime identifiers", () => {
  for (const [client, keys] of Object.entries({
    codex: ["CODEX_SESSION_ID", "CODEX_TOOL_CALL_ID", "CODEX_THREAD_ID", "CODEX_SANDBOX"],
    claude: ["CLAUDE_SESSION_ID", "CLAUDE_CODE_SESSION_ID", "CLAUDE_CODE_ENTRYPOINT", "CLAUDECODE"],
    hermes: ["HERMES_SESSION_ID"],
  })) {
    for (const key of keys) assert.equal(metricClient({ [key]: "present" }), client);
    assert.equal(metricClient(Object.fromEntries(keys.map(k => [k, "present"]))), client);
  }
});

test("ambiguous or inactive shell markers never guess a client", () => {
  assert.equal(metricClient({ CODEX_SESSION_ID: "a", CLAUDE_SESSION_ID: "b" }), "unknown");
  assert.equal(metricClient({ HERMES_SESSION_ID: "a", ANTIGRAVITY_AGENT: "1" }), "unknown");
  assert.equal(metricClient({ CODEX_HOME: "x", CLAUDE_CONFIG_DIR: "y", HERMES_HOME: "z" }), "unknown");
  assert.equal(metricClient({ CODEX_SANDBOX: "off", CLAUDECODE: "0", HERMES_SESSION_ID: " " }), "unknown");
  assert.equal(metricClient({ CODEX_SESSION_ID: "a", CLAUDECODE: "false" }), "codex");
});

test("explicit hook provenance takes precedence over inherited shell markers", () => {
  assert.equal(metricClient({ PATHOS_N1ND_CLIENT: "hermes", CODEX_SESSION_ID: "a" }), "hermes");
  assert.equal(metricClient({ PATHOS_N1ND_CLIENT: "invalid", CLAUDE_SESSION_ID: "a" }), "unknown");
});
