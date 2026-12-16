import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,writeFileSync,mkdirSync,readdirSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {readSource,runN1nd} from "../bin/n1nd.mjs";

const query = "alvoOrigem";

function sandbox() {
  const base = mkdtempSync(join(tmpdir(), "n1origin-"));
  const root = join(base, "root"), mem = join(base, "mem");
  mkdirSync(root);
  mkdirSync(mem);
  writeFileSync(join(root, "a.js"), `abc\nconst ${query}=1;\n`);
  return {base, root, mem};
}

// Isolated env: no client markers inherited from the host session.
function makeEnv(base, mem, extra) {
  const env = {...process.env};
  for (const key of Object.keys(env))
    if (/^(CODEX|CLAUDE|HERMES|ANTHROPIC)/i.test(key) || key.startsWith("PATHOS_N1ND_")) delete env[key];
  return {...env, HOME: base, USERPROFILE: base, PATHOS_MEMORY_HOME: mem, PATHOS_N1ND_SHARED: "0", ...extra};
}

async function cli(root, env, ...args) {
  const lines = [], original = console.log;
  console.log = (...a) => { lines.push(a.join(" ")); };
  try { assert.equal(await runN1nd(args, root, env), 0); }
  finally { console.log = original; }
  return JSON.parse(lines.at(-1));
}

test("read index never crosses origins; stats shows only work", async () => {
  const {base, root, mem} = sandbox();
  const envFor = (origin, client) => makeEnv(base, mem, {PATHOS_N1ND_ORIGIN: origin, PATHOS_N1ND_CLIENT: client});
  const matches = [[2, `const ${query}=1;`]];

  for (const origin of ["work", "lab", "proof"]) {
    // First read in this origin is a miss, even if other origins already indexed the file.
    const first = readSource(root, envFor(origin, "codex"), "a.js", query);
    assert.equal(first.hit, false, `${origin}: first read must miss`);
    assert.deepEqual(first.matches, matches);
    // Another client in the same origin reuses the offsets.
    const second = await cli(root, envFor(origin, "claude"), "read", "a.js", query);
    assert.equal(second.hit, true, `${origin}: second client must hit`);
    assert.deepEqual(second.matches, matches);
  }

  // Same client, same origin: still a hit, so the misses above were isolation and not a broken cache.
  assert.equal(readSource(root, envFor("lab", "codex"), "a.js", query).hit, true);

  // stats --all reports shared reads from work only, whichever origin asks.
  const byClient = rows => Object.fromEntries(rows.map(r => [r.client, r]));
  const expected = {codex: {calls: 1, hits: 0, crossClient: 0}, claude: {calls: 1, hits: 1, crossClient: 1}};
  for (const origin of ["work", "lab", "proof"]) {
    const stats = await cli(root, envFor(origin, "codex"), "stats", "--all");
    const rows = byClient(stats.sharedReads);
    assert.deepEqual(Object.keys(rows).sort(), ["claude", "codex"], `${origin}: clients`);
    for (const [client, want] of Object.entries(expected))
      for (const [field, value] of Object.entries(want))
        assert.equal(rows[client][field], value, `${origin}: ${client}.${field}`);
  }
});

test("metrics disabled writes nothing for any origin", async () => {
  const {base, root, mem} = sandbox();
  for (const origin of ["work", "lab", "proof"]) {
    const env = makeEnv(base, mem, {PATHOS_N1ND_ORIGIN: origin, PATHOS_N1ND_CLIENT: "codex", PATHOS_N1ND_METRICS: "0"});
    assert.equal(readSource(root, env, "a.js", query).hit, false);
    const viaCli = await cli(root, {...env, PATHOS_N1ND_CLIENT: "claude"}, "read", "a.js", query);
    assert.equal(viaCli.hit, false, `${origin}: no index without metrics`);
  }
  assert.deepEqual(readdirSync(mem), []);
});
