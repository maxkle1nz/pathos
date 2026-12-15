import {test} from "node:test";
import assert from "node:assert/strict";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {mkdtempSync,writeFileSync} from "node:fs";
import {runN1nd,catalogRequest} from "../bin/n1nd.mjs";

test("wc -l counts LF per path without executing commands or assuming final LF",async t=>{
  const cwd=mkdtempSync(join(tmpdir(),"wc384-"));
  const env={...process.env,PATHOS_MEMORY_HOME:join(cwd,"mem"),PATHOS_N1ND_CLIENT:"codex"};
  const log=[];
  t.mock.method(console,"log",v=>log.push(v));
  for(const [name,text] of Object.entries({"a.py":"é\r\nz","b.md":"x","c.ini":"","d.txt":"\n\n"}))
    writeFileSync(join(cwd,name),text);
  for(const flags of [[],["--brief"]]){
    assert.equal(await runN1nd(["advise",...flags,"wc -l a.py b.md c.ini d.txt"],cwd,env),0);
    const hit=JSON.parse(log.at(-1));
    assert.equal(hit.receipt.operation,"lf-count/v1");
    assert.deepEqual(hit.answer,{"a.py":1,"b.md":0,"c.ini":0,"d.txt":2});
  }
  await runN1nd(["advise","Count lines in a.py"],cwd,env);
  assert.deepEqual(JSON.parse(log.at(-1)).answer,{"a.py":2});
  const before=log.length;
  await assert.rejects(runN1nd(["advise","wc -l a.py missing.txt"],cwd,env),/file not found/);
  assert.doesNotMatch(log.slice(before).join(""),/answerSha256/);
});
test("wc -l rejects shell syntax and unsupported paths",()=>{
  for(const s of ["wc -L a.py","wc -l","wc -l a.py a.py","wc -l a.py | sort","wc -l ../a.py","wc -l -x.py","wc -l a.py;id","wc -l *.py","wc -l /a.py","wc -l $x","wc -l a.py\nid","wc -l a.exe"])
    assert.equal(catalogRequest(s),undefined,s);
  const cmd="wc -l "+Array.from({length:12},(_,i)=>i+".txt").join(" ");
  assert.equal(catalogRequest(cmd).files.length,12);
  assert.equal(catalogRequest(cmd+" x.txt"),undefined);
});
