import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { archiveMission, assertLocalDeliveryEligible, isMissionActive, startMission } from "../bin/mission.mjs";
import { runPool } from "../bin/pool.mjs";

const prompt = "Conte as linhas de a.txt";
const args = ["exec", "-m", "offline", prompt];

function setup(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "n1nd-formal-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, "work");
  mkdirSync(cwd);
  writeFileSync(join(cwd, "a.txt"), "um\ndois\n");
  const home = join(root, "home");
  mkdirSync(home);
  const env = {
    PATHOS_MEMORY_HOME: join(root, "memory"), PATHOS_POOL_CONFIG: join(root, "accounts.json"),
    PATHOS_POOL_STATE: join(root, "state.json"), USERPROFILE: home, HOME: home,
    PATHOS_N1ND_METRICS: "0", PATHOS_N1ND_REPORTS: "0", PATHOS_GUARD_INBOX: "0",
  };
  const io = { out: "", err: "" };
  // platform win32 without --allow-windows-uac: reaching the model flow throws, so it proves no dispatch.
  const run = (extra = {}, a = args) => runPool("codex", a, {
    cwd, env, platform: "win32", readOnly: true, guardInbox: null,
    stdout: { write: (s) => { io.out += s; } }, stderr: { write: (s) => { io.err += s; } }, ...extra,
  });
  const archived = () => {
    const dir = join(env.PATHOS_MEMORY_HOME, "missions", "archive");
    return existsSync(dir) ? readdirSync(dir).map((f) => JSON.parse(readFileSync(join(dir, f), "utf8"))) : [];
  };
  return { cwd, env, io, run, archived };
}

test("--report alone: local answer, new file, automatic mission archived with local usage and no session", async (t) => {
  const w = setup(t);
  assert.equal(await w.run({ report: "out.md", profile:"enxuto" }), 0);
  assert.deepEqual(JSON.parse(w.io.out), { "a.txt": 2 });
  assert.equal(readFileSync(join(w.cwd, "out.md"), "utf8"), w.io.out);
  const [m, ...rest] = w.archived();
  assert.equal(rest.length, 0);
  assert.equal(m.automaticPool, true);
  assert.equal(m.finalState, "DONE");
  assert.equal(m.exitCode, 0);
  assert.equal(m.sessionId, null);
  assert.equal(m.usageStatus, "local");
  assert.equal(m.usage.source, "n1nd-local");
  assert.equal(m.usage.totalTokens, 0);
  assert.equal(m.usage.model, null);
  assert.equal(m.account,null);
  assert.equal(m.localDelivery.verified,true);
  assert.equal(m.localDelivery.operation,"lines/v1");
  assert.equal(m.task, null);
  assert.equal(m.verification.status, "unverified");
  assert.equal(m.measurementIncomplete, undefined);
  assert.match(w.io.err, /\[n1nd local\]/);
});

test("existing report, link report and missing folder refuse before any write or archive", async (t) => {
  const w = setup(t);
  writeFileSync(join(w.cwd, "keep.md"), "old");
  await assert.rejects(w.run({ report: "keep.md" }), /não será sobrescrito/);
  assert.equal(readFileSync(join(w.cwd, "keep.md"), "utf8"), "old");
  await assert.rejects(w.run({ report: "nope/out.md" }), /ausente ou é um link/);
  try {
    symlinkSync(join(w.cwd, "a.txt"), join(w.cwd, "link.md"));
    await assert.rejects(w.run({ report: "link.md" }), /não será sobrescrito/);
    assert.equal(readFileSync(join(w.cwd, "a.txt"), "utf8"), "um\ndois\n");
  } catch (err) {
    if (!["EPERM", "EACCES"].includes(err.code)) throw err;
  }
  assert.equal(w.io.out, "");
  assert.deepEqual(w.archived(), []);
});

test("explicit mission: report written, mission stays open for manual close", async (t) => {
  const w = setup(t);
  startMission({ id: "formal-one", workspace: w.cwd, agent: `codex:${process.pid}`, report: "mission.md" }, { cwd: w.cwd, env: w.env });
  assert.equal(await w.run({ mission: "formal-one" }), 0);
  assert.equal(readFileSync(join(w.cwd, "mission.md"), "utf8"), w.io.out);
  assert.equal(isMissionActive("formal-one", w.env), true);
  assert.deepEqual(w.archived(), []);
  assert.match(w.io.err, /segue aberta/);
  assert.match(w.io.err, /sha256:[0-9a-f]{64}/);
  // Same report again: never overwritten, never duplicated.
  await assert.rejects(w.run({ mission: "formal-one" }), /entrega local registrada/);
  assert.equal(readFileSync(join(w.cwd, "mission.md"), "utf8"), w.io.out);
});

test("explicit mission receipt: done keeps local usage without default account and exposes a changed report", async (t) => {
  const w = setup(t);
  startMission({ id: "formal-rcpt", workspace: w.cwd, agent: `codex:${process.pid}`, report: "r.md" }, { cwd: w.cwd, env: w.env });
  assert.equal(await w.run({ mission: "formal-rcpt" }), 0);
  const ok = await archiveMission("formal-rcpt", { env: w.env, force: true, stderr: null });
  assert.equal(ok.mission.localDelivery.verified, true);
  assert.equal(ok.mission.usageStatus, "local");
  assert.equal(ok.mission.account, null);
  startMission({ id: "formal-chg", workspace: w.cwd, agent: `codex:${process.pid}`, report: "c.md" }, { cwd: w.cwd, env: w.env });
  assert.equal(await w.run({ mission: "formal-chg" }), 0);
  writeFileSync(join(w.cwd, "c.md"), "alterado");
  const bad = await archiveMission("formal-chg", { env: w.env, force: true, stderr: null });
  assert.equal(bad.mission.localDelivery.verified, false);
  assert.equal(bad.mission.localDelivery.reason, "report-changed");
});

test("explicit mission refuses a different client, an existing model run and a live foreign pid", async (t) => {
  const w = setup(t);
  startMission({ id: "formal-cl", workspace: w.cwd, agent: `claude:${process.pid}`, report: "cl.md" }, { cwd: w.cwd, env: w.env });
  await assert.rejects(w.run({ mission: "formal-cl" }), /cliente claude/);
  startMission({ id: "formal-pid", workspace: w.cwd, agent: `codex:${process.ppid}`, report: "pid.md" }, { cwd: w.cwd, env: w.env });
  await assert.rejects(w.run({ mission: "formal-pid" }), /segue vivo/);
  assert.equal(existsSync(join(w.cwd, "cl.md")) || existsSync(join(w.cwd, "pid.md")), false);
  assert.throws(() => assertLocalDeliveryEligible({ workspace: w.cwd, agent: { client: "codex" }, poolRun: {} }, { client: "codex", workspace: w.cwd }), /execução, sessão ou log/);
});

test("explicit mission with matching --report works; mismatch, unknown and conflicting flags fail closed", async (t) => {
  const w = setup(t);
  startMission({ id: "formal-two", workspace: w.cwd, agent: `codex:${process.pid}`, report: "two.md" }, { cwd: w.cwd, env: w.env });
  await assert.rejects(w.run({ mission: "formal-two", report: "other.md" }), /difere/);
  await assert.rejects(w.run({ mission: "formal-absent" }), /não está ativa/);
  await assert.rejects(w.run({ mission: "formal-two", noMission: true }), /--mission ou --no-mission/);
  await assert.rejects(w.run({ mission: "../x" }));
  assert.equal(existsSync(join(w.cwd, "two.md")), false);
  assert.equal(await w.run({ mission: "formal-two", report: "two.md" }), 0);
  assert.equal(existsSync(join(w.cwd, "two.md")), true);
});

test("--no-mission with --report writes the file and registers nothing; plain --leitura is unchanged", async (t) => {
  const w = setup(t);
  assert.equal(await w.run({ report: "nm.md", noMission: true }), 0);
  assert.equal(readFileSync(join(w.cwd, "nm.md"), "utf8"), w.io.out);
  assert.deepEqual(w.archived(), []);
  w.io.out = "";
  assert.equal(await w.run(), 0);
  assert.deepEqual(JSON.parse(w.io.out), { "a.txt": 2 });
  assert.deepEqual(w.archived(), []);
});

test("ineligible flows keep the model path and never become local", async (t) => {
  const w = setup(t);


  await assert.rejects(w.run({ report: "x.md", watchSilenceSec: 5 }), /Windows/);
  await assert.rejects(w.run({ report: "x.md", allowPaid: true }), /Windows/);
  await assert.rejects(w.run({ report: "x.md" }, ["exec", "-m", "offline", "Explique a.txt"]), /Windows/);
  await assert.rejects(w.run({ report: "x.md" }, ["exec", "-m", "offline", prompt, "extra"]), /Windows/);
  await assert.rejects(w.run({ report: "x.md", readOnly: false }), /Windows/);
  await assert.rejects(w.run({ report: "x.md", env: { ...w.env, PATHOS_N1ND_AUTO: "0" } }), /Windows/);
  assert.equal(w.io.out, "");
  assert.equal(existsSync(join(w.cwd, "x.md")), false);
  assert.deepEqual(w.archived(), []);
});

import {policyFor} from "../bin/n1nd.mjs";
import {netAggregate,netReport} from "../bin/n1nd-net.mjs";
test("zero executor requires a fresh local receipt, and coordinator cost counts once",async t=>{
  const w=setup(t);
  assert.equal(await w.run({report:"observed.md"}),0);
  const [m]=w.archived();
  const interval=(role,session,n)=>{
    const sample=inputTokens=>({metric:{session,currentModel:"control",source:"native-codex",client:"codex",inputTokens,
      cacheReadTokens:0,cacheCreationTokens:0,outputTokens:0,totalTokens:inputTokens}});
    return {role,before:sample(0),after:sample(n)};
  };
  const record=o=>policyFor(w.cwd,w.env,null,{request:prompt,output:w.io.out,verified:true,pair:"p",coordinationComplete:true,...o});
  const dispatch={id:"local",method:"dispatch",localMission:m.id,comparisonModel:"control",
    usage:[interval("coordination","b",40)],costNanoUsd:400,coordinationCostNanoUsd:400};
  assert.throws(()=>record({...dispatch,output:"{}"}),/verified local/);
  assert.throws(()=>record({...dispatch,request:"other"}),/verified local/);
  record({id:"model",method:"direct",usage:[interval("task","model",100),interval("coordination","a",20)],costNanoUsd:1200,coordinationCostNanoUsd:200});
  record(dispatch);
  assert.throws(()=>record({...dispatch,id:"again",usage:[interval("coordination","c",2)]}),/already accounted/);
  const a=netAggregate(netReport(w.env.PATHOS_MEMORY_HOME));
  assert.equal(a.tokens.net,80);
  assert.equal(a.tokens.n1ndCoordination,40);
  assert.equal(a.usd.net,800/1e9);
});

test("common read-only flags and stdout-only lists use the same local proof",async t=>{
  const w=setup(t);
  const original=Object.freeze(["exec","-s","read-only","--model","offline","wc -l a.txt"]);
  assert.equal(await w.run({report:"lf.json"},original),0);
  assert.deepEqual(JSON.parse(w.io.out),{"a.txt":2});
  w.io.out="";
  assert.equal(await w.run({},["exec","-m","offline","- Conte as linhas de a.txt\n- Calcule o SHA256 de a.txt"]),0);
  assert.equal(JSON.parse(w.io.out).routing.local,2);
  assert.equal(w.archived().length,1);
  w.io.out="";
  const ordered=Object.freeze(["-p","Por favor, conte as linhas e SHA256 de a.txt","--model","offline","--permission-mode","plan"]);
  const out={write:value=>{w.io.out+=value;}};
  assert.equal(await runPool("claude",ordered,{cwd:w.cwd,env:w.env,readOnly:true,report:"both.json",
    platform:"win32",stdout:out,stderr:{write(){}},guardInbox:null}),0);
  assert.equal(JSON.parse(w.io.out).operations.length,2);
  assert.equal(w.archived().length,2);
  await assert.rejects(w.run({},["exec","-m","offline","- Conte as linhas de a.txt\n- Explique a.txt"]),/Windows/);
});
