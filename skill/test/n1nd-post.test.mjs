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
