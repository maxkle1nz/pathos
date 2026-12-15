import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileSizeRequest } from '../bin/n1nd-find-many.mjs';

const spec = (files) => ({ goal: 'Count bytes', files, accept: 'json' });

test('recognises PT and EN byte-size requests', () => {
  assert.deepEqual(fileSizeRequest('Qual o tamanho de package.json em bytes?'), spec(['package.json']));
  assert.deepEqual(fileSizeRequest('Tamanho em bytes de a.js e b.py'), spec(['a.js', 'b.py']));
  assert.deepEqual(fileSizeRequest('Conte os bytes de a.js'), spec(['a.js']));
  assert.deepEqual(fileSizeRequest('What is the size of foo.txt in bytes?'), spec(['foo.txt']));
  assert.deepEqual(fileSizeRequest('Count bytes in a.txt and b.txt'), spec(['a.txt', 'b.txt']));
  assert.deepEqual(fileSizeRequest('Count bytes in a.txt, b.txt and c.md.'), spec(['a.txt', 'b.txt', 'c.md']));
  assert.deepEqual(fileSizeRequest('Conte bytes em cfg/a.yml'), spec(['cfg/a.yml']));
});

test('accepts 1 to 12 files only', () => {
  const names = (n) => Array.from({ length: n }, (_, i) => `f${i}.js`);
  assert.deepEqual(fileSizeRequest('Conte os bytes de ' + names(12).join(', ')), spec(names(12)));
  assert.equal(fileSizeRequest('Conte os bytes de ' + names(13).join(', ')), undefined);
  assert.equal(fileSizeRequest('Conte os bytes de a.js e A.JS'), undefined);
});

test('rejects other metrics, totals and write intent', () => {
  for (const text of [
    'wc -c a.js',
    'Conte os bytes de a.js com total',
    'Count bytes in a.js and total',
    'Qual o tamanho de a.js em KB?',
    'Qual o tamanho de a.js em linhas?',
    'Conte os bytes de a.js em LF',
    'Count lines in a.js',
    'Some os bytes de a.js e b.js',
    'Conte os bytes de a.js e apague b.js',
    'Count bytes in a.js and write b.js',
    'Qual o tamanho de a.js em bytes e salve em b.txt?',
    'Conte os bytes de *.js',
    'Conte os bytes de dir/',
    'Conte os bytes de a.exe',
    '',
    42,
  ]) assert.equal(fileSizeRequest(text), undefined, String(text));
});

test('rejects dangerous paths and multiline text', () => {
  for (const text of [
    'Conte os bytes de ../a.js',
    'Conte os bytes de a/../b.js',
    'Conte os bytes de /etc/a.txt',
    'Conte os bytes de C:/a.txt',
    'Conte os bytes de -a.js',
    'Conte os bytes de .env.js',
    'Conte os bytes de a//b.js',
    'Conte os bytes de a.js; rm b.js',
    'Conte os bytes de `a.js`',
    'Conte os bytes de a.js\nb.js',
  ]) assert.equal(fileSizeRequest(text), undefined, JSON.stringify(text));
});

import {mkdtempSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {localCatalog} from '../bin/n1nd.mjs';

test('byte size includes BOM and CRLF, preserves empty files and shares compound proof',()=>{
  const root=mkdtempSync(join(tmpdir(),'size-'));
  const env={PATHOS_MEMORY_HOME:root,PATHOS_N1ND_METRICS:'0'};
  const ask=q=>localCatalog(root,env,q);
  writeFileSync(join(root,'a.txt'),'\ufeffé\r\nx');
  writeFileSync(join(root,'b.txt'),'');
  const result=ask('Tamanho em bytes de a.txt e b.txt');
  assert.deepEqual(result.answer,{'a.txt':8,'b.txt':0});
  assert.equal(result.receipt.operation,'bytes/v1');
  const combo=ask('Conte linhas e bytes de a.txt');
  assert.deepEqual(combo.answer.operations.map(r=>r.answer['a.txt']),[2,8]);
  assert.equal(combo.receipt.refsDeduplicated,1);
  assert.equal(ask('Count bytes in a.txt').receipt.refs[0].sha256,combo.receipt.refs[0].sha256);
  assert.equal(ask('wc -l a.txt').answer['a.txt'],1);
});
