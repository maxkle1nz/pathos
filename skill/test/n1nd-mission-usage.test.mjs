import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {measuredAttempt,missionAttempts,runResult} from "../bin/n1nd-results.mjs";
import {attempt} from "../bin/n1nd-pool.mjs";
import {projectKey} from "../bin/n1nd.mjs";
import {netReport,netAggregate} from "../bin/n1nd-net.mjs";
test("recover only complete, exact one-shot native usage without adding a partial stream",()=>{
  const entry={reason:"initial",source:"missing",tokens:2,ok:true};
  const usage={sessionId:"sid",source:"telemetry",totalTokens:8,inputTokens:2,cacheReadTokens:3,cacheCreationTokens:2,outputTokens:1};
  const archive={id:"job",automaticPool:true,usageStatus:"measured",finalState:"DONE",account:{home:"a"},poolRun:{sessionId:"sid"},sessionId:"sid",usage};
  const run={attempts:1,details:[entry],mission:"job",announced:"sid",archive};
  assert.deepEqual(measuredAttempt(run,entry),{...entry,source:"archive",tokens:8});
  for(const variant of [{attempts:2},{announced:"other"},{mission:"new"},{archive:{...archive,usage:{...usage,totalTokens:9}}},{archive:{...archive,finalState:"DEAD"}}])
    assert.equal(measuredAttempt({...run,...variant},entry),entry);
});
test("retry cost by mission, separated by reason and isolated by root",async()=>{
  const root=mkdtempSync(join(tmpdir(),"mission-cost-"));
  const env={PATHOS_MEMORY_HOME:root,PATHOS_N1ND_ORIGIN:"work"};
  await runResult("claude",root,env,async e=>{
    e.n1ndRun.bindMission("m1","registration");
    for(const reason of ["initial","account","silence","report"]){
      e.n1ndRun.reason=reason;
      const meter=attempt("claude",root,e);
      meter.line(JSON.stringify({type:"result",usage:{input_tokens:2,output_tokens:1}}));
      await meter.finish(reason==="report");
    }
    return 0;
  });
  const id=projectKey(root,env),ledger=missionAttempts(root,id,"m1");
  assert.equal(ledger.executorTokens,12);
  assert.equal(ledger.netTokens,null);
  assert.equal(ledger.coordinationTokens,null);
  assert.equal(missionAttempts(root,id,"other"),null);
  assert.equal(missionAttempts(root,"a".repeat(64),"m1"),null);
  assert.throws(()=>missionAttempts(root,id,"../m1"));
  const stats=netAggregate(netReport(root)).pool;
  assert.equal(stats.attemptReasons.silence.knownTokens,3);
  assert.equal(stats.attemptReasons.account.failed,1);
  assert.equal(stats.attemptReasons.report.calls,1);
  assert.equal(stats.model.streamTokens,12);
  await runResult("claude",root,env,async e=>{
    e.n1ndRun.bindMission("m1","registration");
    assert.equal(missionAttempts(root,id,"m1").executorTokens,null);
    return 1;
  });
  assert.equal(missionAttempts(root,id,"m1").executorTokens,null);
  await runResult("claude",root,env,async e=>{
    e.n1ndRun.bindMission("m1","new-registration");
    return 1;
  });
  assert.equal(missionAttempts(root,id,"m1"),null);
});
