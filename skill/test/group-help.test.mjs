import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../bin/pathos.mjs", import.meta.url));
const run = (...args) => spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", cli, ...args], { encoding: "utf8", windowsHide:true });

// Groups that print their own, richer help.
const OWN_HELP = new Set(["specialist", "agent", "pool", "memory", "mission", "inbox", "found", "role", "session", "map", "tell"]);

test("--help of a command group shows that group's usage, not another group's", () => {
  const groups = [...new Set([...run("--help").stdout.matchAll(/^\s+pathos ([a-z][a-z0-9-]*)/gm)].map((m) => m[1]))];
  assert.ok(groups.length >= 15);
  for (const group of groups.filter((name) => !OWN_HELP.has(name))) {
    const result = run(group, "--help");
    assert.equal(result.status,0,result.stderr);
    const out = group==="janitor" ? JSON.parse(result.stdout).usage : result.stdout;
    assert.match(out, new RegExp("^ *pathos " + group + "(?![a-z0-9-])", "m"), group + " help lists its own usage");
    const others = [...out.matchAll(/^ *pathos ([a-z][a-z0-9-]*)/gm)].map((m) => m[1]).filter((name) => name !== group);
    assert.deepEqual(others, [], group + " help leaks other groups");
  }
});

test("usage --help is the usage group, and an unknown group falls back to the full list", () => {
  assert.match(run("usage", "--help").stdout, /pathos usage <sample\|mark/);
  assert.doesNotMatch(run("usage", "--help").stdout, /pathos memory init/);
  assert.match(run("bogus", "--help").stdout, /pathos status/);
});

test("Specialist lists its dedicated lifecycle and verification commands",()=>{
  const {stdout,status}=run("specialist","--help");
  assert.equal(status,0);
  for(const command of ["assign","plan","read","expect","verify-read","dashboard","send","claim"])
    assert.ok(stdout.includes("pathos specialist "+command+" "),command);
  assert.doesNotMatch(stdout,/pathos memory init/);
});
