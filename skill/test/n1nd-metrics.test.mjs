import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { allMetrics, classifyPlan, readMetrics, recordMetric } from "../bin/n1nd-metrics.mjs";

test("daily cross-project totals count partial suggestions and unique receipts without inventing savings", () => {
  const root = mkdtempSync(join(tmpdir(), "n1nd-global-"));
  for (const name of ["a","b"]) {
    const dir = join(root, name.repeat(64));
    const env = { PATHOS_N1ND_CLIENT: "hermes" };
    assert.ok(recordMetric(dir, "advice", {channel:"manual", detected:true, suggested:true, partial:true}, env));
    for (const kind of ["apply","apply","undo"]) assert.ok(recordMetric(dir, kind, {receipt:"secret-id"}, env));
  }
  const r = allMetrics(root);
  assert.deepEqual([r.catalogs,r.checks,r.suggestions,r.receipts,r.undos,r.savingsUsd], [2,2,2,2,2,null]);
  assert.equal(r.dailyUTC.find(x => x.channel === "manual").subtasks, 2);
  assert.equal(r.dailyUTC.find(x => x.channel === "execution").receipts, 2);
  assert.ok(!JSON.stringify(r).includes("secret-id"));
});

const fixture = () => join(mkdtempSync(join(tmpdir(), "pathos-metrics-")), "catalog");

test("generic suggestions count recent repeats per directory even after a skip", () => {
  const dir = fixture();
  const plan = { generic: "PRIVATE_REQUEST" };
  const advise = (cwd = "A", suggested = true) => recordMetric(dir, "advice", {
    plan, cwd, channel: "prompt", detected: true, suggested,
  });
  advise("A", false);
  assert.deepEqual(readMetrics(dir).genericActivity, { calls: 0, repeatsWithin30m: 0 });
  advise(); advise("B");
  assert.equal(classifyPlan(dir, "A", plan, "scope"), true);
  advise();
  assert.deepEqual(readMetrics(dir).genericActivity, { calls: 3, repeatsWithin30m: 1 });
  assert.equal(readMetrics(dir).genericSkips.scope, 0);
  const file = join(dir, "metrics.sqlite");
  const db = new DatabaseSync(file);
  try { db.exec("UPDATE generic_advice SET suggested=unixepoch()-1801"); }
  finally { db.close(); }
  advise(); advise();
  assert.deepEqual(readMetrics(dir).genericActivity, { calls: 5, repeatsWithin30m: 2 });
  assert.equal(readFileSync(file).includes(plan.generic), false);
});

test("literal matches require prior advice, same directory and spans, recent and distinct", () => {
  const dir = fixture();
  const plan = { out: "SECRET.txt", use: [["in",1,2]] };
  const advise = () => recordMetric(dir, "advice", { plan, cwd: "A", channel: "prompt", detected: true, suggested: true });
  const apply = (cwd = "A", p = plan, receipt = "r") => recordMetric(dir, "apply", { plan: p, cwd, receipt });
  apply(); advise(); apply("B", plan, "other"); apply("A", { ...plan, use: [["in",1,3]] }, "span");
  const db = new DatabaseSync(join(dir, "metrics.sqlite"));
  db.exec("UPDATE literal_matches SET suggested=unixepoch()-1801");
  db.close();
  apply("A", plan, "expired");
  assert.deepEqual(readMetrics(dir).literalPlans, { suggested: 1, assembledWithin30m: 0 });
  advise(); apply();
  assert.equal(readMetrics(dir).literalPlans.assembledWithin30m, 0);
  apply("A", plan, "fresh"); apply("A", plan, "fresh"); advise();
  assert.deepEqual(readMetrics(dir).literalPlans, { suggested: 1, assembledWithin30m: 1 });
  for (const file of readdirSync(dir)) assert.equal(readFileSync(join(dir, file)).includes("SECRET.txt"), false);
});

test("client counts link last advice to first receipt without guessing conflicting origins", () => {
  const dir = fixture();
  const data = { cwd: "A", plan: { out: "x", use: [] }, channel: "manual", detected: true, suggested: true };
  const codex = { CODEX_THREAD_ID: "PRIVATE-ID" };
  const claude = { CLAUDECODE: "1" };
  const hermes = { PATHOS_N1ND_CLIENT: "hermes" };
  for (const env of [{ ...codex, ...claude }, codex, claude]) assert.ok(recordMetric(dir, "advice", data, env));
  for (const env of [hermes, codex]) assert.ok(recordMetric(dir, "apply", { ...data, receipt: "one" }, env));
  recordMetric(dir, "advice", data, codex);
  const report = readMetrics(dir);
  assert.deepEqual(report.literalLinks, [{ advisor: "claude", executor: "hermes", plans: 1 }]);
  assert.deepEqual(report.clients.map(c => [c.client, c.checks, c.receipts]),
    [["claude",1,0], ["codex",2,0], ["hermes",0,1], ["unknown",1,0]]);
  for (const file of readdirSync(dir)) assert.equal(readFileSync(join(dir, file)).includes("PRIVATE-ID"), false);
});

test("routing counts proposals per call even when learning changes the same batch", () => {
  const dir = fixture();
  assert.equal(readMetrics(dir).route.calls, 0);
  assert.equal(existsSync(dir), false);
  assert.ok(recordMetric(dir, "route", { batch: "a", local: [], pending: [{}, {}] }));
  assert.ok(recordMetric(dir, "route", { batch: "a", local: [{}], pending: [{}] }));
  assert.ok(recordMetric(dir, "route", { batch: "b", local: [{}], pending: [] }));
  assert.deepEqual(readMetrics(dir).route, { calls: 3, uniqueBatches: 2, localProposals: 2, pending: 3 });
  assert.equal(readMetrics(dir).accept.calls, 0);
  assert.ok(recordMetric(dir, "accept", { learned: { a: {}, b: {} }, skipped: ["c"], candidates: { d: {} } }));
  assert.ok(recordMetric(dir, "accept", { learned: {}, skipped: ["a"] }));
  assert.deepEqual(readMetrics(dir).accept, { calls: 2, learned: 2, skipped: 2, candidates: 1 });
});

test("receipt retries are distinct from new writes and execution errors", () => {
  const dir = fixture();
  for (const receipt of ["one", "one", "two"]) assert.ok(recordMetric(dir, "apply", { receipt }));
  for (const receipt of ["one", "one"]) assert.ok(recordMetric(dir, "undo", { receipt }));
  for (const action of ["route", "apply", "apply", "accept", "undo", "unexpected"])
    assert.ok(recordMetric(dir, "error", { action }));
  const report = readMetrics(dir);
  assert.deepEqual(report.apply, { calls: 3, uniqueReceipts: 2 });
  assert.deepEqual(report.undo, { calls: 2, uniqueReceipts: 1 });
  assert.deepEqual(report.errors, { route: 1, accept: 1, apply: 2, undo: 1, other: 1 });
  assert.equal(report.route.calls + report.accept.calls, 0);
});

test("no raw identifiers, paths, job data or exception text in storage or report", () => {
  const dir = fixture();
  const secret = "PRIVATE-N1ND-SENTINEL";
  assert.ok(recordMetric(dir, "route", { batch: secret, local: [{ text: secret }], pending: [{ request: secret }] }));
  assert.ok(recordMetric(dir, "accept", { learned: { [secret]: secret }, skipped: [secret] }));
  assert.ok(recordMetric(dir, "apply", { receipt: secret, path: secret }));
  assert.ok(recordMetric(dir, "error", { action: secret, message: secret }));
  assert.equal(JSON.stringify(readMetrics(dir)).includes(secret), false);
  for (const file of readdirSync(dir)) assert.equal(readFileSync(join(dir, file)).includes(secret), false);
});

test("malformed results and unavailable storage cannot manufacture success or throw on write", () => {
  const dir = fixture();
  for (const kind of ["route", "accept", "apply", "undo", "unknown"])
    assert.equal(recordMetric(dir, kind, {}), false);
  assert.equal(existsSync(dir), false);
  writeFileSync(dir, "occupied");
  assert.equal(recordMetric(dir, "apply", { receipt: "one" }), false);
  assert.equal(readFileSync(dir, "utf8"), "occupied");
});

test("advice is separate from execution and accepts only fixed channel counts", () => {
  const dir = fixture();
  for (const [detected, suggested] of [[false, false], [true, false], [true, true]])
    assert.ok(recordMetric(dir, "advice", { channel: "prompt", detected, suggested, text: "PRIVATE-SENTINEL" }));
  for (const channel of ["manual", "inline", "brief"])
    assert.ok(recordMetric(dir, "advice", { channel, detected: true, suggested: true }));
  assert.equal(recordMetric(dir, "advice", { channel: "PRIVATE-SENTINEL", detected: true, suggested: true }), false);
  assert.equal(recordMetric(dir, "advice", { channel: "manual", detected: false, suggested: true }), false);
  const report = readMetrics(dir);
  assert.deepEqual(report.advice.prompt, { checks: 3, detected: 2, suggested: 1 });
  assert.equal(report.advice.manual.checks, 1);
  assert.equal(report.route.calls + report.apply.calls, 0);
  for (const file of readdirSync(dir)) assert.equal(readFileSync(join(dir, file)).includes("PRIVATE-SENTINEL"), false);
});

test("global adoption counts partial syntax proofs once and skips lab and legacy catalogs", () => {
  const root = mkdtempSync(join(tmpdir(), "syntax-global-"));
  for (const name of ["a","b","c","d"]) {
    const env = { PATHOS_N1ND_CLIENT:"hermes", PATHOS_N1ND_ORIGIN:name==="c"?"lab":"work" };
    const event = {channel:"manual", detected:true, suggested:false, elapsed:1, query:name.repeat(32), status:"partial",
      syntaxLink:name.repeat(64), syntaxProof:{producer:name==="b"?"hermes":"codex", reused:true}};
    for (let i=0;i<2;i++) assert.ok(recordMetric(join(root,name.repeat(64)), "advice", event, env));
  }
  const r = allMetrics(root,new Set(["d".repeat(64)]));
  assert.equal(r.syntaxAdoption.queries,2);
  assert.equal(r.syntaxAdoption.cached,2);
  assert.equal(r.syntaxAdoption.crossAgent,1);
  assert.equal(r.completedLocal,0);
  assert.equal(r.savingsUsd,null);
});

test('direct syntax items exclude lab, keep failed items separate and never inflate linked adoption',()=>{
  const root=mkdtempSync(join(tmpdir(),'recipes-'));
  for(const origin of ['work','lab']){
    const dir=join(root,(origin==='work'?'a':'b').repeat(64));
    const env={PATHOS_N1ND_CLIENT:'codex',PATHOS_N1ND_ORIGIN:origin};
    for(const proof of [undefined,{syntaxOk:false},{syntaxOk:true,reused:true,producer:'hermes'}])
      assert.ok(recordMetric(dir,'syntaxRecipe',{mode:'batch',proof},env));
    assert.ok(recordMetric(dir,'syntaxRecipe',{mode:'single',proof:{syntaxOk:true}},env));
    assert.equal(readMetrics(dir).syntaxRecipes.items,4);
  }
  const r=allMetrics(root);
  assert.equal(r.syntaxAdoption.queries,0);
  assert.deepEqual(r.syntaxRecipes,{items:4,batchItems:3,compiled:1,cached:1,crossAgent:1,
    pending:0,running:0,failed:1,unavailable:1});
});

test('shadow labels stay separate from actual suggestions and reject arbitrary text',async()=>{
  const {processShadow}=await import('../bin/n1nd-reasons.mjs');
  assert.equal(processShadow('Execution exceeded the deadline before the job could finish.'),'timeout');
  assert.equal(processShadow('O job não excedeu o limite'),'other');
  const root=mkdtempSync(join(tmpdir(),'shadow-')),dir=join(root,'a'.repeat(64));
  for(const [i,shadow] of ['timeout','child','other','private-value'].entries())
    assert.ok(recordMetric(dir,'advice',{channel:'manual',detected:false,suggested:false,status:'direct',query:String(i).repeat(32),elapsed:1,shadow},{PATHOS_N1ND_CLIENT:'hermes'}));
  const r=allMetrics(root);
  assert.deepEqual(r.processShadow,{child:1,timeout:1,other:1});
  assert.equal(r.suggestions,0);
  assert.equal(JSON.stringify(readMetrics(dir)).includes('private-value'),false);
});

test('process reviews bind once to local predictions and exclude lab records',async()=>{
  const {reviewProcess}=await import('../bin/n1nd-metrics.mjs');
  const root=mkdtempSync(join(tmpdir(),'reviews-'));
  for(const origin of ['work','lab']){
    const dir=join(root,(origin==='work'?'a':'b').repeat(64));
    const env={PATHOS_N1ND_ORIGIN:origin,PATHOS_N1ND_CLIENT:'codex'};
    for(const [i,[shadow,actual]] of [['child','child'],['timeout','other'],['other','child'],['other','other']].entries()){
      const query=String(i).repeat(32);
      assert.ok(recordMetric(dir,'advice',{channel:'manual',detected:false,suggested:false,status:'direct',query,elapsed:1,shadow},env));
      assert.equal(reviewProcess(dir,query,actual,env).duplicate,false);
      assert.equal(reviewProcess(dir,query,actual,env).duplicate,true);
      assert.throws(()=>reviewProcess(dir,query,'timeout',env),/Conflicting/);
    }
    assert.throws(()=>reviewProcess(dir,'f'.repeat(32),'child',env),/No local/);
    assert.throws(()=>reviewProcess(dir,'0'.repeat(32),'text',env),/Invalid/);
  }
  assert.deepEqual(allMetrics(root).processReviews,{hit:1,wrong:1,missed:1,declined:1});
});

test('same verified result counts once per query and groups only identified clients per catalog',()=>{
  const root=mkdtempSync(join(tmpdir(),'answers-'));
  for(const c of ['a','b','c']){
    const dir=join(root,c.repeat(64));
    for(const [i,client] of ['codex','unknown','hermes','codex'].entries()){
      const env={PATHOS_N1ND_CLIENT:client,PATHOS_N1ND_ORIGIN:c==='c'?'lab':'work'};
      const answerKey=(i===3?'e':c==='b'&&i===2?'a':'f').repeat(64);
      const result={channel:'manual',detected:true,suggested:false,status:'completed',elapsed:1,
        localOperation:'lines/v1',query:String(i).repeat(32),answerKey};
      assert.ok(recordMetric(dir,'advice',result,env));
      assert.ok(recordMetric(dir,'advice',result,env));
    }
  }
  assert.deepEqual(allMetrics(root).answerEvidence,{linked:8,repeats:3,crossClientGroups:1});
});
