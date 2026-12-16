import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, writeFileSync, existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

for (const client of ['claude','codex']) test(client+' post-read scopes and consumes once', () => {
  const cwd = mkdtempSync(join(tmpdir(),'n1nd-post-'));
  const file = join(cwd,'src.py');
  writeFileSync(file,'def soma(a,b):\n'+'    # local test\n'.repeat(120)+'    return a+b\n');
  function hook(data, session_id='one') {
    const p = spawnSync(process.execPath,[fileURLToPath(new URL('../bin/n1nd-post.mjs',import.meta.url)),client],{
      cwd,windowsHide:true,encoding:'utf8',env:{...process.env,HOME:cwd,USERPROFILE:cwd,PATHOS_MEMORY_HOME:join(cwd,'mem')},
      input:JSON.stringify({cwd,session_id,...data})});
    assert.equal(p.status,0,p.stderr);
    return p.stdout;
  }
  const request={hook_event_name:'UserPromptSubmit',prompt:'After reading the file, copy function soma to new.py'};
  const read={hook_event_name:'PostToolUse',...(client==='codex'?{tool_name:'exec_command',tool_input:{cmd:'cat src.py'}}:{tool_name:'Read',tool_input:{file_path:file}})};
  hook(request);
  assert.equal(hook(read,'two'),'');
  assert.equal(hook({...read,tool_name:'Write'}),'');
  assert.equal(hook({...read,tool_input:{cmd:'cat src.py; echo x',file_path:'../src.py'}}),'');
  hook({...request,prompt:'Do not copy function soma to new.py'});
  assert.equal(hook(read),'');
  hook(request);
  const message=JSON.parse(hook(read)).hookSpecificOutput.additionalContext;
  assert.match(message,/preview/);
  assert.match(message,/echo '\{"preview".+\}' \| pathos n1nd --root \. --write apply$/);
  assert.doesNotMatch(message,/local test/);
  assert.equal(hook(read),'');
  assert.equal(existsSync(join(cwd,'new.py')),false);
  writeFileSync(join(cwd,'other.py'),'def soma(a,b):\n    return 0\n');
  for (const prompt of ['Copy function soma from src.py to result.py','Copie a função soma de src.py para result.py']) {
    hook(request);
    const early=JSON.parse(hook({...request,prompt})).hookSpecificOutput;
    assert.equal(early.hookEventName,'UserPromptSubmit');
    assert.match(early.additionalContext,/preview/);
    assert.match(early.additionalContext,/src\.py/);
    assert.match(early.additionalContext,/result\.py/);
    assert.doesNotMatch(early.additionalContext,/local test|other\.py/);
    assert.equal(hook(read),'');
    assert.equal(existsSync(join(cwd,'result.py')),false);
  }
  for (const prompt of ['Leia src.py e copie a função soma para result.py',
    'Copy function soma from ../src.py to result.py','Copy function soma from missing.py to result.py',
    'Copy function soma from src.py to result.py and run tests','Do not copy function soma from src.py to result.py']) {
    assert.equal(hook({...request,prompt}),'');
    assert.equal(hook(read),'');
  }
});

test('PowerShell scalar digest requires two distinct independently verified events',async()=>{
  const {localCatalog}=await import('../bin/n1nd.mjs');
  const {createHash}=await import('node:crypto');
  const cwd=mkdtempSync(join(tmpdir(),'n1nd-ps-'));
  const env={...process.env,HOME:cwd,USERPROFILE:cwd,PATHOS_MEMORY_HOME:join(cwd,'mem'),PATHOS_N1ND_ORIGIN:'lab',
    PATHOS_N1ND_AUTO:'1',PATHOS_N1ND_METRICS:'1'};
  const file=join(cwd,'demo.cfg');
  writeFileSync(file,'one');
  const digest=s=>createHash('sha256').update(s).digest('hex');
  const cmd="(Get-FileHash -LiteralPath 'demo.cfg' -Algorithm SHA256).Hash";
  function emit(id,command=cmd,output=digest('one').toUpperCase(),workdir=cwd){
    const input={cwd,session_id:'test',hook_event_name:'PostToolUse',tool_name:'exec_command',
      tool_use_id:id,tool_input:{cmd:command,workdir},tool_response:{exit_code:0,output}};
    const p=spawnSync(process.execPath,[fileURLToPath(new URL('../bin/n1nd-post.mjs',import.meta.url)),'codex'],
      {cwd,windowsHide:true,env,input:JSON.stringify(input),encoding:'utf8'});
    assert.equal(p.status,0,p.stderr);
  }
  const check=()=>localCatalog(cwd,{...env,PATHOS_N1ND_CLIENT:'claude'},'hash demo.cfg');
  emit('bad',cmd,digest('two'));
  emit('suffix',cmd+'; echo ok');
  emit('cwd',cmd,undefined,join(cwd,'sub'));
  emit('first');emit('first');
  assert.equal(check(),undefined);
  emit('second','(Get-FileHash demo.cfg).Hash');
  writeFileSync(file,'changed');
  assert.equal(check().answer['demo.cfg'],digest('changed'));
});

test('manual direct links only once to verified content in the same turn',()=>{
  const cwd=mkdtempSync(join(tmpdir(),'direct-link-'));
  const env={...process.env,HOME:cwd,USERPROFILE:cwd,PATHOS_MEMORY_HOME:join(cwd,'mem'),PATHOS_N1ND_CLIENT:'codex',PATHOS_N1ND_ORIGIN:'lab'};
  writeFileSync(join(cwd,'demo.cfg'),'one');
  function node(file,args,event){
    const r=spawnSync(process.execPath,[fileURLToPath(new URL('../bin/'+file+'.mjs',import.meta.url)),...args],{
      cwd,env,encoding:'utf8',windowsHide:true,input:JSON.stringify(event)});
    assert.equal(r.status,0,r.stderr);
    return r.stdout;
  }
  const cli=(...args)=>node('pathos',['n1nd',...args]);
  const stats=()=>JSON.parse(cli('stats')).afterDirect;
  const hook=(cmd,output,tool_use_id,session_id='s',client='codex')=>node('n1nd-post',[client],{
    cwd,session_id,tool_use_id,hook_event_name:cmd?'PostToolUse':'UserPromptSubmit',tool_name:'exec_command',
    tool_input:{cmd},tool_response:{exit_code:0,output}});
  const ask=()=>cli('advise','Review progress today');
  const set=q=>hook('pathos n1nd advise "Review progress today"',q,'a');
  const read='cat demo.cfg';
  const q=ask();
  set(q);
  hook(read,'one','1','other');
  hook(read,'one','2','s','claude');
  hook(read,'wrong','3');
  assert.deepEqual(stats(),{read:0,sha256:0});
  hook(read,'one','4');
  set(q);
  hook(read,'one','5');
  set(ask());
  hook('','','6');
  hook(read,'one','7');
  assert.deepEqual(stats(),{read:1,sha256:0});
  set(ask());
  hook('sha256sum demo.cfg','7692c3ad3540bb803c020b3aee66cd8887123234ea0c6e7143c0add73ff431ed  demo.cfg','8');
  assert.deepEqual(stats(),{read:1,sha256:1});
});
