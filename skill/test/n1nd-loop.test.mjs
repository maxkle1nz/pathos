import {test} from "node:test";
import assert from "node:assert/strict";
import {openReader} from "../bin/n1nd-loop.mjs";
import {attempt} from "../bin/n1nd-pool.mjs";
import {netReport} from "../bin/n1nd-net.mjs";
import {metricClient} from "../bin/n1nd-metrics.mjs";
import {mkdtempSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
test("loopback rejects unauthenticated and unsafe paths",async()=>{
 const s=await openReader(process.cwd(),()=>({matches:[]}));
 try{
  for(const [file,t,status] of [["x.js","",400],["../x.js",s.token,400],["x.js",s.token,200]]){
   const r=await fetch("http://127.0.0.1:"+s.port+"/read",{method:"POST",headers:{Authorization:"Bearer "+t},body:JSON.stringify({file,query:"test"})});
   assert.equal(r.status,status);
  }
 }finally{s.close();}
});
test("pool does not count cached input twice or claim missing savings",async()=>{
 const dir=mkdtempSync(join(tmpdir(),"n1pool-"));
 const m=attempt("codex",dir,{PATHOS_MEMORY_HOME:dir});
 m.line(JSON.stringify({type:"turn.completed",usage:{input_tokens:52,cached_input_tokens:45,output_tokens:6}}));
 await m.finish(false);
 const row=netReport(dir).projects[0].pool[0];
 assert.equal(row.streamTokens,58);
 assert.equal(row.failed,1);
 assert.equal(row.observedCoordTokens,null);
 assert.equal(row.netTokens,null);
});
test("desktop fallback and conflict",()=>{
 assert.equal(metricClient({CODEX_APP_RUNTIME_CLI_PATH:"a",CODEX_APP_TOOLS_PIPE_PATH:"b"}),"codex");
 const d={};
 assert.equal(metricClient({CODEX_THREAD_ID:"x",CLAUDECODE:"1"},d),"unknown");
 assert.equal(d.reason,"conflict");
});