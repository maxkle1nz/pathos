import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";
import { callsUsed, projectKey, reserveCall } from "../bin/janitor-budget.mjs";

const day = "2026-12-15";
const temporary = () => mkdtempSync(join(realpathSync(tmpdir()), "janitor-budget-"));

test("specific enrolled root, descendant, alias, unknown slug and unregistered root", t => {
  const base = temporary();
  const old = process.env.PATHOS_MEMORY_HOME;
  process.env.PATHOS_MEMORY_HOME = base;
  t.after(() => {
    if (old === undefined) delete process.env.PATHOS_MEMORY_HOME;
    else process.env.PATHOS_MEMORY_HOME = old;
  });
  const db = new DatabaseSync(join(base, "state.sqlite"));
  t.after(() => db.close());
  db.exec("CREATE TABLE projects(slug TEXT PRIMARY KEY, locator TEXT); CREATE TABLE workspaces(project TEXT, locator TEXT)");
  const parent = join(base, "alpha");
  const child = join(parent, "child");
  const alias = join(base, "alias");
  const other = join(base, "alpha-two");
  for (const path of [join(child, "docs"), alias, other]) mkdirSync(path, { recursive: true });
  const insert = db.prepare("INSERT INTO projects VALUES (?,?)");
  insert.run("parent", join(parent, ".git"));
  insert.run("child", child);
  db.prepare("INSERT INTO workspaces VALUES (?,?)").run("child", alias);
  assert.equal(projectKey(parent), "parent");
  assert.equal(projectKey(child, "child"), "child");
  assert.equal(projectKey(join(child, "docs")), "child");
  assert.equal(projectKey(alias), "child");
  assert.throws(() => projectKey(child, "parent"), /conflicting/);
  assert.throws(() => projectKey(other, "missing"), /Unknown/);
  assert.throws(() => projectKey(other, ""), /Unknown/);
  assert.equal(projectKey(other, "parent"), "parent");
  const fallback = projectKey(other);
  assert.match(fallback, /^root:[a-f0-9]{64}$/);
  assert.equal(fallback, projectKey(other));
  assert.ok(reserveCall(base, fallback, day));
  assert.equal(callsUsed(base, fallback, day), 1);
  insert.run("conflict", alias);
  assert.throws(() => projectKey(alias), /Ambiguous/);
});

test("two exclusive slots each UTC hour, daily total, no private text, projects and UTC days isolated", () => {
  const base = temporary();
  const key = "private-project";
  assert.equal(callsUsed(base, key, day), 0);
  assert.deepEqual(readdirSync(base), []);
  for (let i = 0; i < 24; i++) {
    const hour = day + "T" + String(i).padStart(2, "0");
    assert.equal(callsUsed(base, key, day, hour), 0);
    assert.equal(reserveCall(base, key, day, hour), true);
    assert.equal(reserveCall(base, key, day, hour), true);
    assert.equal(reserveCall(base, key, day, hour), false);
    assert.equal(callsUsed(base, key, day, hour), 2);
    assert.equal(callsUsed(base, key, day), 2 * (i + 1));
  }
  assert.equal(reserveCall(base, key, day), false);
  assert.equal(callsUsed(base, key, day), 48);
  assert.equal(callsUsed(base, "another", day), 0);
  assert.equal(callsUsed(base, key, "2026-12-16"), 0);
  assert.ok(reserveCall(base, "another", day));
  assert.ok(reserveCall(base, key, "2026-12-16"));
  const slots = readdirSync(base);
  assert.equal(slots.length, 50);
  for (const file of slots) {
    assert.doesNotMatch(file, /private-project|another/);
    assert.equal(statSync(join(base, file)).size, 0);
  }
});

test("legacy daily slots count against their modification hour and day without being replaced", () => {
  const base = temporary();
  const key = "demo";
  const prefix = "cerebras-" + createHash("sha256").update(key).digest("hex") + "-" + day + "-";
  for (let i = 0; i < 8; i++) {
    const path = join(base, prefix + i + ".slot");
    writeFileSync(path, "");
    const when = new Date(day + (i ? "T00:55:00Z" : "T01:02:00Z"));
    utimesSync(path, when, when);
  }
  assert.equal(callsUsed(base, key, day), 8);
  assert.equal(callsUsed(base, key, day, day + "T01"), 1);
  assert.ok(!reserveCall(base, key, day, day + "T00"));
  assert.ok(reserveCall(base, key, day, day + "T01"));
  assert.ok(!reserveCall(base, key, day, day + "T01"));
  for (let h = 2; h < 24; h++) {
    const hour = day + "T" + String(h).padStart(2, "0");
    for (let i = 0; i < 2; i++) reserveCall(base, key, day, hour);
  }
  assert.equal(callsUsed(base, key, day), 48);
  assert.ok(!reserveCall(base, key, day, day + "T23"));
});

test("invalid keys, dates and unsafe locations never reserve anything", () => {
  const base = temporary();
  for (const op of [callsUsed, reserveCall]) {
    for (const key of [undefined, "", " ", null, false, "/", "../test", {}, "root:short"]) {
      assert.throws(() => op(base, key, day), /budget key/);
    }
    for (const badDay of ["2026-02-29", "2026-05-00", "2026-12-15Z", null, undefined]) {
      assert.throws(() => op(base, "good", badDay), /budget day/);
    }
    for (const badHour of ["2026-12-16T00", day + "T24", day + "T1", day + "T10Z", null]) {
      assert.throws(() => op(base, "good", day, badHour), /budget hour/);
    }
    for (const path of ["relative", "//invalid.example/share", join(base, "missing")]) {
      assert.throws(() => op(path, "good", day), /directory/);
    }
  }
  assert.deepEqual(readdirSync(base), []);
});

test("parallel reservations from independent workers cannot exceed two in one UTC hour", async () => {
  const base = temporary();
  const module = new URL("../bin/janitor-budget.mjs", import.meta.url).href;
  const results = await Promise.all(Array.from({ length: 4 }, () => new Promise((resolve, reject) => {
    const worker = new Worker(
      "const { workerData: d, parentPort } = require('node:worker_threads');" +
      "import(d.module).then(({ reserveCall }) => parentPort.postMessage(" +
      "Array.from({length: 4}, () => reserveCall(d.base, 'same', d.day, d.day+'T03'))));",
      { eval: true, workerData: { module, base, day } },
    );
    let calls;
    worker.once("message", value => { calls = value; });
    worker.once("error", reject);
    worker.once("exit", code => code === 0 && calls ? resolve(calls) : reject(Error("worker failed")));
  })));
  assert.equal(results.flat().filter(Boolean).length, 2);
  assert.equal(callsUsed(base, "same", day), 2);
});
