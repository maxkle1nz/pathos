import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,readFileSync,existsSync,linkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {copyRequest} from '../bin/n1nd-auto.mjs';
const q='Copy function soma from src.py to result.py';
const flags=['exec','-m','gpt-6.1-terra','-s','workspace-write'];
import {executeCopy} from '../bin/n1nd-auto.mjs';
import {createHash} from 'node:crypto';
test('hash only, no links, no compound requests or traversal',()=>{
 const cwd=mkdtempSync(join(tmpdir(),'hash-'));
 const job=q=>copyRequest('codex',['exec','-m','x','-s','read-only',q],cwd);
 const run=q=>executeCopy('codex',job(q),{PATHOS_N1ND_METRICS:'0'});
 for(const q of ['compare sha256 ../a.zip and b.zip','compare sha256 a.zip and b.zip and sign','Copy function a from a.py to b.py','verify sha256 of a.zip = bad']) assert.equal(job(q),undefined);
 const file=join(cwd,'a.zip'),other=join(cwd,'b.zip');
 writeFileSync(file,'abc');writeFileSync(other,'abc');
 const q='Compare SHA-256 de a.zip e b.zip';
 assert.equal(run(q).equal,true);
 writeFileSync(other,'xyz');
 assert.equal(run(q).equal,false);
 assert.equal(run('Confira SHA256 de a.zip = '+createHash('sha256').update('abc').digest('hex')).equal,true);
 assert.equal(run('Verify SHA256 of a.zip = '+'0'.repeat(64)).equal,false);
 linkSync(file,join(cwd,'link.zip'));
 assert.throws(()=>run(q));
});
test('requires explicit writable scope and single task',()=>{
 for(const args of [[...flags,q+' and test'],[...flags,'-s','read-only',q],['exec','-m','x',q],[...flags,q.replace('src','../src')],[...flags,'--json',q],[...flags,'-c','sandbox_mode="read-only"',q]])
  assert.equal(copyRequest('codex',args,'.'),undefined);
});
for(const tool of ['codex','claude'])test('pool '+tool+' create only',()=>{
 const cwd=mkdtempSync(join(tmpdir(),'safe-'));
 const run=(msg)=>spawnSync(process.execPath,[fileURLToPath(new URL('../bin/pathos.mjs',import.meta.url)),'pool','run',tool,'--no-mission','--',...(tool==='codex'?flags:['-p','--model','sonnet','--permission-mode','acceptEdits']),msg],{cwd,windowsHide:true,encoding:'utf8',timeout:7000,env:{...process.env,PATHOS_MEMORY_HOME:join(cwd,'mem'),HOME:cwd,USERPROFILE:cwd}});
 const src=join(cwd,'src.py'),out=join(cwd,'result.py');
 const body='def soma(x):\r\n    return x+1\r\n';
 writeFileSync(src,'# header\r\n'+body+'# end\r\n');
 const r=run(q);
 assert.equal(r.status,0,r.stderr);
 assert.ok(JSON.parse(r.stdout).receipt);
 assert.equal(readFileSync(out,'utf8'),body);
 writeFileSync(out,'owner');
 assert.notEqual(run(q).status,0);
 assert.equal(readFileSync(out,'utf8'),'owner');
 for(const dest of ['sitecustomize.py','conftest.py','setup.py']){
  assert.notEqual(run(q.replace('result.py',dest)).status,0);
  assert.ok(!existsSync(join(cwd,dest)));
 }
 writeFileSync(src,body+body);
 assert.notEqual(run(q.replace('result.py','dup.py')).status,0);
 assert.ok(!existsSync(join(cwd,'dup.py')));
 writeFileSync(src,body);linkSync(src,join(cwd,'alias.py'));
 assert.notEqual(run(q.replace('result.py','linked.py')).status,0);
 assert.ok(!existsSync(join(cwd,'linked.py')));
});
