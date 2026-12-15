import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { hermesAfterDirect } from "../bin/n1nd-hermes-stats.mjs";

const epoch = 2_000_000_000;
const now = (epoch + 600) * 1000;
const privateText = "synthetic transcript and source path marker";
const id = key => key.repeat(32);
const direct = fields => JSON.stringify({ choice: "direct", ...fields });

function fixture() {
  const home = mkdtempSync(join(tmpdir(), "n1nd-hermes-audit-"));
  const hermesHome = join(home, "hermes");
  mkdirSync(hermesHome);
  mkdirSync(join(home, "n1nd-metrics"));
  const stateFile = join(hermesHome, "state.db");
  return { home, hermesHome, stateFile };
}

function writeCatalog({ home }, key, rows, origin) {
  const directory = join(home, "n1nd-metrics", key.repeat(64));
  mkdirSync(directory);
  const path = join(directory, "metrics.sqlite");
  const db = new DatabaseSync(path);
  try {
    db.exec(`CREATE TABLE consultations (id TEXT PRIMARY KEY, at INTEGER, client TEXT, channel TEXT, state TEXT);
      CREATE TABLE advice_batches (id TEXT PRIMARY KEY, group_id TEXT, size INTEGER)`);
    const consultation = db.prepare("INSERT INTO consultations VALUES (?, ?, 'hermes', ?, ?)");
    const batch = db.prepare("INSERT INTO advice_batches VALUES (?, ?, ?)");
    for (const row of rows) {
      consultation.run(id(row.key), epoch + row.at, row.channel ?? "manual", row.state ?? "direct");
      if (row.group) batch.run(id(row.key), id(row.group), row.size);
    }
    if (origin) {
      db.exec("CREATE TABLE metric_origin (origin TEXT PRIMARY KEY)");
      db.prepare("INSERT INTO metric_origin VALUES (?)").run(origin);
    }
  } finally {
    db.close();
  }
  return path;
}

function writeState({ stateFile }, messages) {
  const db = new DatabaseSync(stateFile);
  try {
    db.exec(`CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT, timestamp REAL,
      role TEXT, tool_calls TEXT, tool_call_id TEXT, tool_name TEXT, content TEXT)`);
    const insert = db.prepare(`INSERT INTO messages (session_id, timestamp, role, tool_calls, tool_call_id,
      tool_name, content) VALUES (?, ?, ?, ?, ?, ?, ?)`);
    for (const row of messages) {
      insert.run(row.session, epoch + row.at, row.role, row.calls ? JSON.stringify(row.calls) : null,
        row.callId ?? null, row.tool ?? null, row.content ?? privateText);
    }
  } finally {
    db.close();
  }
}

function toolCall(name, args, callId = "synthetic-next-call") {
  return { id: callId, type: "function", function: { name, arguments: JSON.stringify(args) } };
}

function exchange(session, at, output, nextCalls, { newMessage = false, brief = false } = {}) {
  const callId = `advise-${session}`;
  const command = `pathos n1nd --client hermes advise${brief ? " --brief" : ""} '${privateText}'`;
  return [
    { session, at, role: "assistant", calls: [toolCall("terminal", { command }, callId)] },
    { session, at: at + 2, role: "tool", callId, tool: "terminal", content: output },
    ...(newMessage ? [{ session, at: at + 3, role: "user" }] : []),
    { session, at: at + 4, role: "assistant", calls: nextCalls },
  ];
}

function audit({ home, hermesHome }, excluded = new Set()) {
  return hermesAfterDirect(home, { HERMES_HOME: hermesHome }, excluded, 1, now);
}

const zero = { linked: 0, next: 0, nativeReadOrSearch: 0, readOrSearch: 0, readAndSearch: 0, read: 0, search: 0 };
const read = toolCall("read_file", { path: privateText });
const search = toolCall("search_files", { pattern: privateText });

test("links an exact query, a complete batch, and a unique plain brief result without exposing raw data", () => {
  const lab = fixture();
  const catalogFile = writeCatalog(lab, "a", [
    { key: "a", at: 11 }, { key: "b", at: 11 },
    { key: "c", group: "f", size: 2, at: 31 }, { key: "d", group: "f", size: 2, at: 32 },
    { key: "e", at: 51, channel: "brief" },
  ]);
  const batchBrief = `${JSON.stringify({ index: 0, answer: "direct", batchId: id("f") })}\n${JSON.stringify({ index: 1, answer: "direct" })}`;
  const shellSearch = toolCall("terminal", { command: `rg '${privateText}'` });
  writeState(lab, [
    ...exchange("synthetic-session-exact", 10, direct({ queryId: id("a") }), [read, search]),
    ...exchange("synthetic-session-batch", 30, JSON.stringify({ output: batchBrief }), [shellSearch], { brief: true }),
    ...exchange("synthetic-session-time", 50, JSON.stringify({ output: "direct\n" }), [read], { brief: true }),
  ]);
  const before = [catalogFile, lab.stateFile].map(path => readFileSync(path));
  const result = audit(lab);
  assert.deepEqual(result, {
    schema: "hermes-after-direct/v1", hours: 1, windowSeconds: 120, unavailableCatalogs: 0, directGroups: 4,
    byId: { linked: 2, next: 2, nativeReadOrSearch: 1, readOrSearch: 2, readAndSearch: 1, read: 1, search: 2 },
    byTime: { ...zero, linked: 1, next: 1, nativeReadOrSearch: 1, readOrSearch: 1, read: 1 },
    sessions: 3, unmatched: 0, overlaps: 0, savings: null,
  });
  const serialized = JSON.stringify(result);
  for (const marker of [privateText, "synthetic-session-", "synthetic-next-call", id("a"), id("f"), lab.home]) {
    assert.equal(serialized.includes(marker), false);
  }
  assert.deepEqual([catalogFile, lab.stateFile].map(path => readFileSync(path)), before);
});

test("a new user message stops attribution of the subsequent tool round", () => {
  const lab = fixture();
  writeCatalog(lab, "a", [{ key: "a", at: 11 }]);
  writeState(lab, exchange("synthetic-new-message", 10, direct({ queryId: id("a") }), [read], { newMessage: true }));
  const result = audit(lab);
  assert.deepEqual(result.byId, { ...zero, linked: 1 });
  assert.deepEqual(result.byTime, zero);
  assert.equal(result.sessions, 0);
  assert.equal(result.savings, null);
});

test("refuses incomplete batches, ambiguous time matches, and invalid exact IDs without falling back", () => {
  const lab = fixture();
  writeCatalog(lab, "a", [
    { key: "a", group: "f", size: 2, at: 11 }, { key: "b", at: 11 },
    { key: "c", at: 31 }, { key: "d", at: 32 }, { key: "e", at: 51 },
  ]);
  writeState(lab, [
    ...exchange("synthetic-incomplete", 10, JSON.stringify({ answer: "direct", batchId: id("f") }), [read]),
    ...exchange("synthetic-ambiguous", 30, direct(), [search]),
    ...exchange("synthetic-invalid-id", 50, direct({ queryId: id("0") }), [read]),
  ]);
  const result = audit(lab);
  assert.equal(result.directGroups, 4);
  assert.equal(result.unmatched, 3);
  assert.deepEqual(result.byId, zero);
  assert.deepEqual(result.byTime, zero);
  assert.equal(result.sessions, 0);
});

test("excludes lab-origin and explicitly excluded catalogs from exact and time attribution", () => {
  const lab = fixture();
  writeCatalog(lab, "a", [{ key: "a", at: 11 }], "lab");
  writeCatalog(lab, "b", [{ key: "b", at: 31 }]);
  writeCatalog(lab, "c", [{ key: "c", at: 51 }]);
  writeState(lab, [
    ...exchange("synthetic-lab", 10, direct({ queryId: id("a") }), [read]),
    ...exchange("synthetic-excluded", 30, direct(), [search]),
    ...exchange("synthetic-work", 50, direct({ queryId: id("c") }), [read]),
  ]);
  const result = audit(lab, new Set(["b".repeat(64)]));
  assert.equal(result.directGroups, 1);
  assert.equal(result.unmatched, 2);
  assert.deepEqual(result.byId, { ...zero, linked: 1, next: 1, nativeReadOrSearch: 1, readOrSearch: 1, read: 1 });
  assert.deepEqual(result.byTime, zero);
  assert.equal(result.sessions, 1);
  assert.equal(result.savings, null);
});
