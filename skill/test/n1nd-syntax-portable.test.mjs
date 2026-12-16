import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,mkdirSync,realpathSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {syntaxProof} from '../bin/n1nd-gold.mjs';

test('syntax lookup rejects relative and project interpreters before consulting cache',()=>{
  const root=realpathSync.native(mkdtempSync(join(tmpdir(),'syntax-portable-')));
  writeFileSync(join(root,'test_demo.py'),'x = 1\n');
  const bin=join(root,'bin');
  mkdirSync(bin);
  const fake=join(bin,'python.exe');
  writeFileSync(fake,'not executable');
  writeFileSync(join(bin,'python311.dll'),'dummy');
  for(const value of ['python','bin/python.exe',fake]){
    assert.throws(()=>syntaxProof(root,{PATHOS_PYTHON:value,PATH:bin},'codex','lookup'),/Python compiler unavailable/);
  }
});

test('Windows lookup recognizes a Python 3.11 layout without executing it',{skip:process.platform!=='win32'},()=>{
  const home=realpathSync.native(mkdtempSync(join(tmpdir(),'syntax-external-')));
  const root=join(home,'workspace');
  mkdirSync(root);
  writeFileSync(join(root,'test_demo.py'),'x = 1\n');
  const exe=join(home,'python.exe');
  writeFileSync(exe,'not executable');
  const env={PATHOS_PYTHON:exe,PATHOS_MEMORY_HOME:join(home,'catalog')};
  const lookup=()=>syntaxProof(root,env,'codex','lookup');
  assert.throws(lookup,/Python compiler unavailable/);
  writeFileSync(join(home,'python311.dll'),'dummy');
  assert.equal(lookup(),undefined);
  writeFileSync(join(home,'python312.dll'),'dummy');
  assert.throws(lookup,/Python compiler unavailable/);
});
