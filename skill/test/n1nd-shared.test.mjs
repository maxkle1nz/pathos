import {test} from "node:test";
import {serve,shared} from "../bin/n1nd-shared.mjs";
import {Readable} from "node:stream";
import {DatabaseSync} from "node:sqlite";
import {setTimeout as wait} from "node:timers/promises";

test("shared reader identifies clients and retires its registration",async()=>{
 const home=mkdtempSync(join(tmpdir(),"reader-"));
 await serve(home,home,(file,query,client)=>({client,matches:[]}),500);
 const rows=[];
 await Promise.all(["codex","claude","hermes"].map(client=>shared(home,home,client,
   Readable.from(['{"file":"a.js","query":"foo"}\n']),{write(line){rows.push(JSON.parse(line));return true;}})));
 assert.deepEqual(rows.map(r=>r.client).sort(),["claude","codex","hermes"]);
 assert.equal(new Set(rows.map(r=>r.instance)).size,1);
 await wait(650);
 const db=new DatabaseSync(join(home,"n1nd-listeners.sqlite"),{readOnly:true});
 try{assert.equal(db.prepare("SELECT count(*) n FROM readers").get().n,0);}finally{db.close();}
});
import assert from "node:assert/strict";
import {runResult,linkStop} from "../bin/n1nd-results.mjs";
import {netReport} from "../bin/n1nd-net.mjs";
import {projectKey} from "../bin/n1nd.mjs";
import {mkdtempSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
test("one coordinator window links once, ambiguous runs stay unpriced",async()=>{
 const root=mkdtempSync(join(tmpdir(),"n1share-"));
 const env={PATHOS_MEMORY_HOME:root,PATHOS_N1ND_CLIENT:"codex",CODEX_THREAD_ID:"private"};
 const id=projectKey(root,env);
 const stop=n=>linkStop(root,id,{client:"codex",currentModel:"x",source:"native-codex",totalTokens:n},"private");
 const run=()=>runResult("claude",root,env,async e=>{e.n1ndRun.attempts++;return 0;});
 await run();stop(10);await run();stop(30);stop(30);
 await run();stop(30);stop(35);
 await Promise.all([run(),run()]);stop(40);
 const rows=netReport(root).projects[0].results;
 assert.equal(rows.find(x=>x.coverage==="turn-window").turnWindowTokens,20);
 assert.equal(rows.find(x=>x.coverage==="ambiguous").runs,1);
 const team=rows.find(x=>x.coverage==="team-window");
 assert.equal(team.runs,2);
 assert.equal(team.turnWindowTokens,null);
 assert.equal(netReport(root).projects[0].teamTurns[0].parentTokens,5);
 assert.equal(rows.find(x=>x.coverage==="no-baseline").turnWindowTokens,null);
 assert.ok(rows.every(x=>x.netTokens===null));
});