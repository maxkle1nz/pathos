import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {hybrid} from '../bin/n1nd-gold.mjs';

const root=mkdtempSync(join(tmpdir(),'npm-natural-'));
writeFileSync(join(root,'package.json'),JSON.stringify({scripts:{test:'node --test',build:'node build.js'}}));

test('natural PT questions about root test/build return inventory only',()=>{
  const cases=[
    ['Sem executar nada, o que digito pra rodar a suíte daqui?',['npm test']],
    ['Não quero rodar agora. Só me diga o comando de teste padrão deste projeto.',['npm test']],
    ['O que digito pra rodar a suíte daqui?',['npm test']],
    ['o que eu digito para rodar os testes deste projeto',['npm test']],
    ['Lista dos comandos de compilação',['npm run build']],
    ['me mostre os comandos de build e teste',['npm run build','npm test']],
    ['Só me diga o comando de teste padrão deste projeto, sem executar nada',['npm test']],
    ['qual comando eu uso pra rodar o build, sem rodar nada?',['npm run build']],
  ];
  for(const [q,commands] of cases){
    const plan=hybrid(root,q);
    assert.ok(plan,q);
    assert.equal(plan.choice,'hybrid');
    assert.equal(plan.answer.executed,false);
    assert.equal(plan.answer.passed,null);
    assert.deepEqual([...plan.commands].sort(),[...commands].sort(),q);
    assert.match(plan.remaining,/No build or test ran/);
  }
});

test('specifics, negations and actions are refused',()=>{
  const refused=[
    'O que digito pra rodar a suíte no CI?',
    'lista dos comandos de compilação do Make',
    'qual o comando de teste padrão de produção',
    'o que digito pra rodar os testes com --watch',
    'o que digito pra rodar os testes do subpacote api',
    'o que digito pra rodar os testes de integração',
    'o que digito pra rodar os testes unitários daqui',
    'só me diga o comando de teste padrão deste projeto, sem o build',
    'o que digito pra rodar a suíte daqui, não consulte o README',
    'rode a suíte daqui',
    'execute o build e me diga o resultado',
    'o que digito pra rodar a suíte daqui e apague o cache',
    'o que digito pra rodar a suíte daqui, sem executar nada e sem ler arquivos',
    'sem executar nada, execute os testes',
    'comandos de teste e teste',
  ];
  for(const q of refused)assert.equal(hybrid(root,q),undefined,q);
});

test('natural questions need the root script to exist',()=>{
  const bare=mkdtempSync(join(tmpdir(),'npm-natural-bare-'));
  writeFileSync(join(bare,'package.json'),JSON.stringify({scripts:{test:'node --test'}}));
  assert.equal(hybrid(bare,'lista dos comandos de compilação'),undefined);
  assert.ok(hybrid(bare,'o que digito pra rodar a suíte daqui'));
});
