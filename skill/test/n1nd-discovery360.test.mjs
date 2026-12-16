import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,unlinkSync,rmdirSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {hybrid,preflight} from '../bin/n1nd-gold.mjs';

test('npm discovery keeps the complete receipt and returns only requested script names',t=>{
  const root=mkdtempSync(join(tmpdir(),'discovery360-'));
  const file=join(root,'package.json');
  const save=scripts=>writeFileSync(file,JSON.stringify({scripts}));
  save({test:'node --test',build:'vite build && private-marker'});
  t.after(()=>{unlinkSync(file);rmdirSync(root);});
  for(const [q,names] of [
    ['Qual comando roda os testes?',['npm test']],
    ['Como rodar o build?',['npm run build']],
    ['How do I run the tests?',['npm test']],
    ['What is the npm build command?',['npm run build']],
    ['Quais são as entradas de teste e build no package.json?',['npm test','npm run build']]
  ]){
    const result=hybrid(root,q);
    assert.deepEqual(result.commands,names);
    assert.deepEqual(result.receipt,preflight(root).receipt);
    assert.equal(result.answer.executed,false);
    assert.ok(names.every(n=>result.remaining.includes(n)));
    assert.ok(!JSON.stringify(result).includes('private-marker'));
  }
  for(const q of ['Não mostre o comando de build','Run the tests','Rode o build',
    'Qual comando roda os testes de integração?','Show the Gradle test command',
    'How do I run tests with pytest?', 'Remova o comando de teste','Como rodar o build de produção?'])
    assert.equal(hybrid(root,q),undefined,q);
  save({test:' ', 'test:unit':'node --test'});
  assert.equal(hybrid(root,'How do I run tests?'),undefined);
  assert.equal(hybrid(root,'Como rodar o build?'),undefined);
});
