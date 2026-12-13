import assert from "node:assert/strict";
import { writeFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../bin/pathos.mjs", import.meta.url));
const notice = fileURLToPath(new URL("../bin/memory-checks-notice.mjs", import.meta.url));
const nodeArgs = ["--disable-warning=ExperimentalWarning"];

test("drift notice reports incomplete and legacy coverage without leaking evidence", async () => {
  const { formatDriftNotice } = await import("../bin/memory-checks-notice.mjs");
  assert.match(formatDriftNotice({ pinned: false, skipped: 0, count: 0, review: 0, first: [] }), /sem baseline: não checado/);
  assert.match(formatDriftNotice({ pinned: true, skipped: 2, count: 0, review: 0, first: [] }), /cobertura parcial: 2 prova/);
  assert.match(formatDriftNotice({ count: 0, review: 0, first: [] }), /cobertura desconhecida/);
  assert.match(formatDriftNotice({ count: 1, review: 0, first: [{ kind: "evidence-changed", id: "proof" }] }), /evidence-changed proof.*cobertura desconhecida/);
  assert.equal(formatDriftNotice({ pinned: true, skipped: 0, count: 0, review: 0, first: [] }), "");
});

function box(t) {
  // On macOS the temporary directory can be an alias of the registered physical root.
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), "pathos-checks-notice-")));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const cwd = join(base, "project");
  mkdirSync(cwd);
  const env = { ...process.env, PATHOS_MEMORY_HOME: join(base, "memory"), LOCALAPPDATA: join(base, "appdata") };
  const run = (args) => spawnSync(process.execPath, [...nodeArgs, cli, ...args], { windowsHide: true, env, cwd, encoding: "utf8" });
  return { cwd, env, run };
}

test("formatChecksNotice stays silent without violations and caps the lines", async () => {
  const { formatChecksNotice } = await import("../bin/memory-checks-notice.mjs");
  assert.equal(formatChecksNotice(null), "");
  assert.equal(formatChecksNotice({ at: 0, project: "p", summary: { passed: 3 }, bad: [] }), "");
  const bad = Array.from({ length: 9 }, (_, i) => ({ id: `d${i}`, title: `regra ${i}`, status: i === 0 ? "timeout" : "fail" }));
  const text = formatChecksNotice({ at: 0, project: "p", summary: { passed: 3 }, bad }, 3 * 60_000);
  const lines = text.split("\n");
  assert.equal(lines.length, 6);
  assert.match(lines[0], /3 respeitadas, 9 violadas · leitura de 3 min/);
  assert.match(lines[1], /^⏱ \[d0\]/);
  assert.match(lines[5], /… e mais 5 \(pathos memory checks\)/);
});

test("refresh writes the cache and the notice names only the violated decisions", (t) => {
  const { cwd, env, run } = box(t);
  assert.equal(run(["memory", "init", "demo"]).status, 0);
  const node = JSON.stringify(process.execPath);
  assert.equal(run(["memory", "decide", "Regra respeitada", "--id", "ok-rule", "--check", `${node} -e "process.exit(0)"`]).status, 0);
  assert.equal(run(["memory", "decide", "Regra violada", "--id", "bad-rule", "--check", `${node} -e "process.exit(3)"`]).status, 0);
  assert.equal(run(["memory", "decide", "Sem checagem", "--id", "plain-rule"]).status, 0);
  const refresh = spawnSync(process.execPath, [...nodeArgs, notice, "--refresh", cwd], { windowsHide: true, env, cwd, encoding: "utf8" });
  assert.equal(refresh.status, 0, refresh.stderr);
  const script = `import { checksNotice } from ${JSON.stringify(new URL("../bin/memory-checks-notice.mjs", import.meta.url).href)}; process.stdout.write(checksNotice(${JSON.stringify(cwd)}, { spawnRefresh: false }));`;
  const shown = spawnSync(process.execPath, [...nodeArgs, "--input-type=module", "-e", script], { windowsHide: true, env, cwd, encoding: "utf8" });
  assert.equal(shown.status, 0, shown.stderr);
  assert.match(shown.stdout, /PATHOS checks · demo \(1 respeitadas, 1 violadas/);
  assert.match(shown.stdout, /✖ \[bad-rule\] Regra violada/);
  assert.doesNotMatch(shown.stdout, /ok-rule|plain-rule/);
});

test("no cache and no project: the notice is empty and never throws", (t) => {
  const { cwd, env } = box(t);
  const script = `import { checksNotice } from ${JSON.stringify(new URL("../bin/memory-checks-notice.mjs", import.meta.url).href)}; process.stdout.write("[" + checksNotice(${JSON.stringify(cwd)}, { spawnRefresh: false }) + "]");`;
  const shown = spawnSync(process.execPath, [...nodeArgs, "--input-type=module", "-e", script], { windowsHide: true, env, cwd, encoding: "utf8" });
  assert.equal(shown.status, 0, shown.stderr);
  assert.equal(shown.stdout, "[]");
});

test("drift refresh works without any executable decision and clears on correction", t => {
  const { cwd, env, run } = box(t);

  assert.equal(run(["memory", "init", "demo"]).status, 0);
  const proof = join(cwd, "proof.txt");
  writeFileSync(proof, "first");
  const record = { kind:"test", state:"pass", scope:"qa", origin:"cli", id:"proof-id", title:"Example",
    evidence:{label:"local",path:proof}, build:"b", environment:"demo", detail:"demo" };
  writeFileSync(join(cwd,"input.json"), JSON.stringify(record));
  assert.equal(run(["memory","record","--file","input.json"]).status, 0);
  const pin = run(["memory", "drift", "--pin", "--json"]);
  assert.equal(pin.status, 0, pin.stderr);
  assert.deepEqual(JSON.parse(pin.stdout).skipped, []);
  const show = () => {
    const refresh = spawnSync(process.execPath, [...nodeArgs, notice, "--refresh", cwd, "demo"], { windowsHide: true, env, cwd: tmpdir() });
    assert.equal(refresh.status, 0);
    const script = `import { checksNotice } from ${JSON.stringify(new URL("../bin/memory-checks-notice.mjs", import.meta.url).href)}; process.stdout.write(checksNotice(process.cwd(), {spawnRefresh:false}));`;
    const result = spawnSync(process.execPath, [...nodeArgs,"--input-type=module","-e",script], { windowsHide: true, env, cwd, encoding:"utf8" });
    assert.equal(result.status, 0);
    return result.stdout;
  };
  writeFileSync(proof, "second");
  assert.match(show(), /evidence-changed proof-id/);
  writeFileSync(proof, "first");
  assert.equal(show(), "");
});
