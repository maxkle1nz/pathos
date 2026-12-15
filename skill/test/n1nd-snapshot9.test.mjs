import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, linkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { composeBrief, withReadBatch } from '../bin/n1nd-brief.mjs';

function fixture(t, count = 2) {
  const root = mkdtempSync(join(tmpdir(), 'n1nd-batch-'));
  const names = [];
  for (let i = 0; i < count; i++) {
    names.push(`f${i}.txt`);
    writeFileSync(join(root, `f${i}.txt`), `um\ndois ${i}\ntres\n`);
  }
  return { root, names };
}

const spec = (files, goal = 'Conte linhas') => ({ goal, accept: 'json', files });
const codeOf = (fn) => {
  try { fn(); } catch (e) { return e.code; }
  return null;
};

test('lote reaproveita leitura e mantém resposta e recibo', (t) => {
  const { root, names } = fixture(t);
  const plain = composeBrief(root, spec(names));
  const stats = {};
  const [a, b] = withReadBatch(() => [composeBrief(root, spec(names)), composeBrief(root, spec(names))], stats);
  assert.deepEqual(a, plain);
  assert.deepEqual(b, plain);
  assert.equal(stats.reads, 2);
  assert.equal(stats.hits, 2);
  assert.equal(stats.cached, 2);
});

test('sem reaproveitar entre lotes nem fora do lote', (t) => {
  const { root, names } = fixture(t);
  const s1 = {};
  const s2 = {};
  withReadBatch(() => composeBrief(root, spec(names)), s1);
  withReadBatch(() => composeBrief(root, spec(names)), s2);
  assert.equal(s1.hits, 0);
  assert.equal(s2.hits, 0);
  assert.equal(s2.reads, 2);
});

test('fonte alterada durante o lote é recusada na reutilização', (t) => {
  const { root, names } = fixture(t);
  const code = codeOf(() => withReadBatch(() => {
    composeBrief(root, spec(names));
    writeFileSync(join(root, names[0]), 'outro conteudo bem maior\nlinha\n');
    composeBrief(root, spec(names));
  }));
  assert.equal(code, 'changed');
});

test('alteração depois da última leitura é pega no final do lote', (t) => {
  const { root, names } = fixture(t);
  const code = codeOf(() => withReadBatch(() => {
    composeBrief(root, spec(names));
    writeFileSync(join(root, names[1]), 'x\n');
  }));
  assert.equal(code, 'changed');
});

test('estado limpo após erro e callback assíncrona recusada', (t) => {
  const { root, names } = fixture(t);
  assert.throws(() => withReadBatch(() => { throw new Error('boom'); }), /boom/);
  assert.equal(codeOf(() => withReadBatch(() => Promise.resolve())), 'invalid_spec');
  const stats = {};
  withReadBatch(() => composeBrief(root, spec(names)), stats);
  assert.equal(stats.hits, 0);
});

test('hard link é recusado dentro do lote', (t) => {
  const { root, names } = fixture(t);
  try { linkSync(join(root, names[0]), join(root, 'link.txt')); } catch { t.skip('hard link indisponível'); return; }
  assert.equal(codeOf(() => withReadBatch(() => composeBrief(root, spec(['link.txt'])))), 'hardlink');
});

test('duplicação no mesmo spec continua recusada', (t) => {
  const { root, names } = fixture(t);
  const dup = [names[0], names[0]];
  assert.equal(codeOf(() => composeBrief(root, spec(dup))), 'ambiguous');
  assert.equal(codeOf(() => withReadBatch(() => composeBrief(root, spec(dup)))), 'ambiguous');
});

test('segredo é validado por item mesmo com cache', (t) => {
  const { root, names } = fixture(t);
  writeFileSync(join(root, 'tok.txt'), 'token = abcdefgh12345678\n');
  const code = codeOf(() => withReadBatch(() => {
    composeBrief(root, spec(names));
    composeBrief(root, spec(['tok.txt']));
  }));
  assert.equal(code, 'secret');
});

test('cache limitado a 12 arquivos; excedentes seguem sem cache', (t) => {
  const { root, names } = fixture(t, 14);
  const stats = {};
  withReadBatch(() => {
    composeBrief(root, spec(names.slice(0, 12)));
    composeBrief(root, spec(names.slice(10, 14)));
  }, stats);
  assert.equal(stats.cached, 12);
  assert.equal(stats.hits, 2);
  assert.equal(stats.reads, 14);
});

import { runPool } from '../bin/pool.mjs';
import { policyHint } from '../bin/n1nd.mjs';
import { existsSync } from 'node:fs';
test('protected content stops local and mixed pool dispatch without leaking the input', async t=>{
  const {root}=fixture(t);
  const env={PATHOS_MEMORY_HOME:join(root,'memory'),PATHOS_N1ND_METRICS:'0',PATHOS_POOL_CODEX_BIN:join(root,'absent')};
  writeFileSync(join(root,'f1.txt'),'api_key = "dummyvalue198432"');
  const q='Calcule o SHA256 de f0.txt e f1.txt';
  const out={write(){assert.fail('Unexpected dispatch');}};
  for(const request of [q,'- '+q+'\n- Explique guide.md','- Conte as linhas de f0.txt\n- Calcule o SHA256 de f1.txt']){
    await assert.rejects(runPool('codex',['exec','-m','offline',request],{
      cwd:root,env,report:'out.json',readOnly:true,platform:'win32',stdout:out,stderr:out,guardInbox:null
    }),error=>error.code==='secret' && error.message.includes('Nenhum hash') && !/dummyvalue|f1.txt/.test(error.message));
    assert.equal(existsSync(join(root,'out.json')),false);
  }
  assert.match(policyHint(root,env,q),/Local read refused/);
});

test('cache stops at 4 MiB even before the file count limit',t=>{
  const {root,names}=fixture(t,5);
  for(const name of names)writeFileSync(join(root,name),'z'.repeat(870000));
  const stats={};
  withReadBatch(()=>{
    composeBrief(root,spec(names));
    composeBrief(root,spec([names[0],names[4]]));
  },stats);
  assert.deepEqual(stats,{reads:6,cached:4,hits:1});
});
