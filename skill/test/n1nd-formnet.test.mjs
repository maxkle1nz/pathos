import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,readdirSync,writeFileSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {policyFor} from "../bin/n1nd.mjs";
import {netReport,netAggregate} from "../bin/n1nd-net.mjs";
import {attempt} from "../bin/n1nd-pool.mjs";

const request="Copy lines 7-11 from file A";
function setup(cwd=mkdtempSync(join(tmpdir(),"formnet-")),workspace=cwd,extraEnv={}){
  const env={PATHOS_MEMORY_HOME:cwd,PATHOS_N1ND_CLIENT:"codex",...extraEnv};
  let seq=0;
  // `shared` reuses a session prefix so counter windows can overlap on purpose.
  function record(pair,method,t,c,other={},shared){
    const id="job"+seq++, s=shared??id;
    const interval=(role,n)=>{
      const sample=v=>({metric:{client:"codex",session:s+role,source:"native-codex",currentModel:"x",inputTokens:v,totalTokens:v,cacheReadTokens:0,cacheCreationTokens:0,outputTokens:0}});
      return {role,before:sample(0),after:sample(n)};
    };
    return policyFor(workspace,env,null,{request,id,pair,method,coordinationComplete:true,verified:true,output:"ok",usage:[interval("task",t),interval("coordination",c)],...other});
  }
  const price=(total)=>({costNanoUsd:total,coordinationCostNanoUsd:100});
  return {cwd,env,record,price,agg:(excluded)=>netAggregate(netReport(cwd,undefined,excluded))};
}
const catalogKey=cwd=>readdirSync(join(cwd,"n1nd")).find(n=>/^[a-f0-9]{64}$/.test(n));

test("aggregate counts only valid pairs, with coordination and failed retries charged",()=>{
  const {record,price,agg}=setup();
  record("a","direct",100,10,price(3000));
  record("a","plan",60,20,price(1000));
  record("a","plan",30,5,{...price(500),verified:false});
  record("b","direct",100,10,price(3000));
  record("b","plan",50,10,price(1000));
  record("c","direct",90,1,price(900));
  record("c","plan",1,1,{...price(100),output:"different"});
  const r=agg();
  assert.equal(r.scope,"work");
  assert.equal(r.pairs,2);
  assert.deepEqual([r.tokens.base,r.tokens.n1nd,r.tokens.net],[220,175,45]);
  assert.deepEqual([r.tokens.baseCoordination,r.tokens.n1ndCoordination],[20,35]);
  assert.equal(r.usd.complete,true);
  assert.ok(Math.abs(r.usd.net-3.5e-6)<1e-12);
  assert.equal(r.coverage.unpairedAttempts,2);
  assert.equal(r.coverage.unpairedTokens,91+2);
  assert.equal(r.coverage.attempts,r.coverage.pairedAttempts+r.coverage.unpairedAttempts);
});

test("net price requires every matched group fully priced",()=>{
  const {record,price,agg}=setup();
  record("a","direct",100,10,price(3000));
  record("a","plan",60,20,price(1000));
  record("b","direct",100,10);
  record("b","plan",50,10);
  const r=agg();
  assert.equal(r.pairs,2);
  assert.equal(r.tokens.net,(110-80)+(110-60));
  assert.equal(r.usd.net,null);
  assert.equal(r.usd.complete,false);
  assert.equal(r.usd.unpricedGroups,1);
});

test("no valid pair means no net, not zero",()=>{
  const {record,agg}=setup();
  record("a","direct",100,10);
  const r=agg();
  assert.equal(r.pairs,0);
  assert.equal(r.tokens.net,null);
  assert.equal(r.usd.net,null);
  assert.equal(r.coverage.unpairedAttempts,1);
});

test("pairs reusing an already counted counter window are not summed twice",()=>{
  const {cwd,record,agg}=setup();
  record("a","direct",100,10,{},"same-d");
  record("a","plan",60,10,{},"same-p");
  assert.throws(()=>record("b","direct",100,10,{},"same-d"),/Overlapping/);
  const other=setup(cwd,mkdtempSync(join(tmpdir(),"second-")));
  other.record("b","direct",100,10,{},"same-d");
  other.record("b","plan",60,10,{},"same-p");
  const r=agg();
  assert.equal(r.pairs,1);
  assert.equal(r.coverage.overlapExcludedPairs,1);
  assert.equal(r.tokens.net,40);
  assert.equal(r.coverage.unpairedAttempts,2);
});

test("excluded catalogs leave the aggregate and are counted",()=>{
  const {cwd,record,agg}=setup();
  record("a","direct",100,10);
  record("a","plan",60,10);
  const hash=readdirSync(join(cwd,"n1nd")).find(n=>/^[a-f0-9]{64}$/.test(n));
  assert.equal(agg().pairs,1);
  const r=agg(new Set([hash]));
  assert.equal(r.pairs,0);
  assert.equal(r.tokens.net,null);
  assert.equal(r.coverage.excludedNonWork,1);
});

test("lab observations without any metrics catalog stay out of the aggregate but remain readable locally",()=>{
  const {cwd,record,agg}=setup(undefined,undefined,{PATHOS_N1ND_ORIGIN:"lab"});
  record("a","direct",100,10);
  record("a","plan",60,10);
  const r=agg();
  assert.equal(r.pairs,0);
  assert.equal(r.tokens.net,null);
  assert.equal(r.coverage.excludedNonWork,1);
  const local=netReport(cwd,catalogKey(cwd));
  assert.equal(local.projects[0].agents[0].matched,1);
});

test("pool attempts from a lab root without advise do not reach the aggregate",async()=>{
  const lab=setup(undefined,undefined,{PATHOS_N1ND_ORIGIN:"lab"});
  await attempt("codex",lab.cwd,lab.env).finish(true);
  const r=lab.agg();
  assert.equal(r.pool.model.calls,0);
  assert.equal(r.coverage.excludedNonWork,1);
  const work=setup();
  await attempt("codex",work.cwd,work.env).finish(true);
  assert.equal(work.agg().pool.model.calls,1);
});

test("unreadable origin registry excludes every catalog instead of leaking",()=>{
  const {cwd,record,agg}=setup();
  record("a","direct",100,10);
  record("a","plan",60,10);
  assert.equal(agg().pairs,1);
  writeFileSync(join(cwd,"n1nd-origins.sqlite"),"not a database");
  const r=agg();
  assert.equal(r.pairs,0);
  assert.equal(r.tokens.net,null);
  assert.equal(r.coverage.originRegistryUnavailable,true);
  assert.ok(r.coverage.excludedNonWork>=1);
});

test("pairs recorded without counter windows leave the economy and are counted",()=>{
  const {cwd,record,agg}=setup();
  record("a","direct",100,10);
  record("a","plan",60,10);
  const db=new DatabaseSync(join(cwd,"n1nd",catalogKey(cwd),"policy.sqlite"));
  for(const {rowid,data} of db.prepare("SELECT rowid,data FROM observations").all()){
    const e=JSON.parse(data);delete e.windows;
    db.prepare("UPDATE observations SET data=? WHERE rowid=?").run(JSON.stringify(e),rowid);
  }
  db.close();
  const r=agg();
  assert.equal(r.pairs,0);
  assert.equal(r.tokens.net,null);
  assert.equal(r.coverage.pairsWithoutWindows,1);
  assert.equal(r.coverage.unpairedAttempts,2);
  assert.equal(r.coverage.attempts,r.coverage.pairedAttempts+r.coverage.unpairedAttempts);
});

test("pool coordination tokens are null without intervals and coverage shows partial data",()=>{
  const {cwd,record,agg}=setup();
  record("a","direct",100,10);
  const key=catalogKey(cwd);
  const db=new DatabaseSync(join(cwd,"n1nd-pool.sqlite"));
  db.exec("CREATE TABLE attempts(project TEXT,client TEXT,mode TEXT,calls INTEGER,failed INTEGER,streamTokens INTEGER,missing INTEGER,ms REAL,PRIMARY KEY(project,client,mode));"+
    "CREATE TABLE coordination(session TEXT,start INTEGER,end INTEGER,project TEXT,client TEXT,mode TEXT,PRIMARY KEY(session,start))");
  db.prepare("INSERT INTO attempts VALUES(?,?,?,2,0,10,0,1)").run(key,"codex","model");
  let c=agg().pool.coordination;
  assert.equal(c.observedTokens,null);
  assert.equal(c.coverage,"none");
  assert.equal(c.calls,2);
  db.prepare("INSERT INTO coordination VALUES('s',0,5,?,?,?)").run(key,"codex","model");
  c=agg().pool.coordination;
  db.close();
  assert.equal(c.observedTokens,5);
  assert.equal(c.coverage,"partial");
});

test("pool section reports calls and coverage without inventing savings",()=>{
  const {agg}=setup();
  const r=agg();
  assert.equal(r.pool.baseline,null);
  assert.equal(r.pool.netTokens,null);
  assert.equal(r.pool.savingsUsd,null);
  assert.deepEqual([r.pool.local.calls,r.pool.model.calls,r.pool.coordination.intervals],[0,0,0]);
  assert.equal(r.pool.coordination.observedTokens,null);
  assert.ok(r.limits.some(l=>/no baseline/.test(l)));
});
