// Pedido em prosa via runPool real: leituras locais ficam locais e só a pergunta simples vai ao modelo.
// Ambiente isolado em diretório temporário; o executor é um script simulado que só grava o prompt
// recebido e a resposta, sem rede, sem CLI real e sem contas reais.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runPool, savePoolConfig } from '../bin/pool.mjs';

const MIXED = 'Conte as linhas de a.txt; Calcule o SHA256 de b.txt; Explique README.md';
const LOCAL = 'Conte as linhas de a.txt; Calcule o SHA256 de b.txt; Conte os bytes de a.txt';

// Lê o plano gravado ao lado do script, registra o prompt recebido e responde como o modelo.
const EXECUTOR = `
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const plan = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'executor.json'), 'utf8'));
const args = process.argv.slice(2);
appendFileSync(plan.log, JSON.stringify({ prompt: args.at(-1) }) + '\\n');
if (plan.mutate) writeFileSync(plan.mutate.path, plan.mutate.content);
const at = args.indexOf('--output-last-message');
if (at >= 0) writeFileSync(args[at + 1], plan.reply);
process.stdout.write(plan.reply + '\\n');
`;

function fixture(extraEnv = {}, executor = {}) {
  const root = mkdtempSync(join(tmpdir(), 'n1nd-prose-pool-'));
  const cwd = join(root, 'work');
  const bin = join(root, 'bin');
  const codexHome = join(root, 'acc-codex');
  for (const dir of [cwd, bin, codexHome]) mkdirSync(dir);
  writeFileSync(join(cwd, 'a.txt'), 'one\ntwo');
  writeFileSync(join(cwd, 'b.txt'), 'other');
  writeFileSync(join(cwd, 'README.md'), '# demo\n');
  writeFileSync(join(codexHome, 'auth.json'), '{}');
  const log = join(root, 'executor.log');
  const reply = JSON.stringify({ answers: [{ id: 3, answer: 'Resumo do README.' }] });
  writeFileSync(join(bin, 'executor.mjs'), EXECUTOR);
  writeFileSync(join(bin, 'executor.json'), JSON.stringify({ log, reply, ...executor }));
  const env = {
    ...process.env, HOME: root, USERPROFILE: root, LOCALAPPDATA: root, APPDATA: root,
    PATHOS_MEMORY_HOME: join(root, 'memory'), PATHOS_N1ND_ORIGIN: 'lab', PATHOS_N1ND_AUTO: '1',
    PATHOS_N1ND_METRICS: '0', PATHOS_GUARD_INBOX: '0',
    PATHOS_POOL_CONFIG: join(root, 'accounts.json'), PATHOS_POOL_STATE: join(root, 'state.json'),
    PATHOS_AGY_SCRIPT: join(root, 'absent.py'), PATHOS_USAGE_RATES: join(root, 'rates.json'),
    CODEX_HOME: join(root, 'codex'), CLAUDE_CONFIG_DIR: join(root, 'claude'),
    PATHOS_POOL_CODEX_BIN: join(bin, 'executor.mjs'), ...extraEnv,
  };
  delete env.POOL_CONTA;
  savePoolConfig({ codex: [{ name: 'a', home: codexHome }] }, env);
  return { root, cwd, env, log, report: join(root, 'relatorio.json') };
}

async function pool(f, request, { extra = [], readOnly = true, report = f.report } = {}) {
  let out = '', err = '', code, error;
  const sink = target => ({ write: chunk => { target.push(chunk); return true; } });
  const o = [], e = [];
  try {
    code = await runPool('codex', ['exec', '-m', 'test-model', ...extra, request], {
      readOnly, report, cwd: f.cwd, env: f.env, allowWindowsUac: true,
      stdout: sink(o), stderr: sink(e), guardInbox: null,
    });
  } catch (caught) { error = caught; }
  out = o.join(''); err = e.join('');
  return { code, error, out, err };
}

const prompts = f => existsSync(f.log)
  ? readFileSync(f.log, 'utf8').trim().split('\n').map(line => JSON.parse(line).prompt) : [];

test('prosa mista entrega relatório combinado e envia só o item 3', async () => {
  const f = fixture();
  const { code, error, err } = await pool(f, MIXED);
  assert.equal(error, undefined);
  assert.equal(code, 0, err);
  const sent = prompts(f);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /README\.md/);
  assert.doesNotMatch(sent[0], /a\.txt|b\.txt|Conte as linhas|Calcule o SHA256/);
  const packet = JSON.parse(readFileSync(f.report, 'utf8'));
  assert.equal(packet.protocol, 'L1GHT/1.0');
  assert.equal(packet.routing.local, 2);
  assert.equal(packet.routing.remote, 1);
  assert.equal(packet.routing.pending, 0);
  assert.deepEqual(packet.routing.results.map(r => r.item), [1, 2, 3]);
  assert.deepEqual(packet.routing.results[0].answer, { 'a.txt': 2 });
  assert.ok(packet.routing.results[1].answer !== undefined);
  assert.deepEqual(packet.routing.results[2], { item: 3, source: 'model', answer: 'Resumo do README.' });
});

test('prosa mista recusa a entrega se o conteúdo local mudar durante a chamada', async () => {
  const f = fixture({}, {});
  writeFileSync(join(f.root, 'bin', 'executor.json'), JSON.stringify({
    log: f.log, reply: JSON.stringify({ answers: [{ id: 3, answer: 'Resumo do README.' }] }),
    mutate: { path: join(f.cwd, 'a.txt'), content: 'one\ntwo\nthree\nfour' },
  }));
  const { code, error, err } = await pool(f, MIXED);
  assert.equal(prompts(f).length, 1);
  assert.ok(error || code !== 0, 'entrega deveria falhar');
  assert.equal(existsSync(f.report), false, 'relatório não pode ser gravado');
  assert.match(err + (error?.message ?? ''), /mudou desde o plano/);
});

test('prosa toda local entrega sem acionar o executor', async () => {
  const f = fixture();
  const { code, error, err } = await pool(f, LOCAL);
  assert.equal(error, undefined);
  assert.equal(code, 0, err);
  assert.equal(prompts(f).length, 0, 'nenhum prompt ao modelo');
  const packet = JSON.parse(readFileSync(f.report, 'utf8'));
  assert.equal(packet.routing.local, 3);
  assert.equal(packet.routing.pending, 0);
  assert.ok(!packet.routing.results.some(r => r.source === 'model'));
});

test('dependência, restrição, escrita e desativado mantêm o pedido inteiro', async () => {
  const cases = [
    { name: 'dependência', request: 'Conte as linhas de a.txt; depois explique README.md com base nesse número' },
    { name: 'restrição', request: 'Conte as linhas de a.txt; Calcule o SHA256 de b.txt; Explique README.md sem citar nomes de arquivos' },
    { name: 'escrita', request: MIXED, options: { readOnly: false } },
    { name: 'desativado', request: MIXED, env: { PATHOS_N1ND_AUTO: '0' } },
  ];
  for (const c of cases) {
    const f = fixture(c.env ?? {});
    await pool(f, c.request, c.options);
    const sent = prompts(f);
    assert.equal(sent.length, 1, c.name);
    assert.ok(sent[0].includes(c.request), `${c.name}: o pedido deve chegar inteiro`);
    if (existsSync(f.report)) {
      const text = readFileSync(f.report, 'utf8');
      assert.doesNotMatch(text, /"protocol":"L1GHT\/1\.0"/, `${c.name}: não pode virar relatório misto`);
    }
  }
});

import {beforeAgent} from '../bin/n1nd.mjs';
test('inline mixed delivery emits a single combined packet without raw executor output',async()=>{
 const f=fixture();
 const r=await pool(f,MIXED,{report:null});
 assert.equal(r.code,0,r.err);
 const packet=JSON.parse(r.out);
 assert.equal(packet.routing.local,2);
 assert.equal(packet.routing.remote,1);
 assert.equal(packet.routing.results[2].answer,'Resumo do README.');
 assert.equal(prompts(f).length,1);
});
test('prompt hook returns verified facts and only pending positions for a mixed request',()=>{
 const f=fixture();
 const hint=beforeAgent(f.cwd,f.env,MIXED);
 const packet=JSON.parse(hint.slice(hint.indexOf('{')));
 assert.deepEqual(packet.remaining,[3]);
 assert.deepEqual(packet.results.map(x=>x.items),[[1],[2]]);
 assert.equal(packet.results[0].answer['a.txt'],2);
});

import {runN1nd} from '../bin/n1nd.mjs';
test('brief keeps the pending text and no phantom batch item in telemetry',async t=>{
 const f=fixture({PATHOS_N1ND_METRICS:'1',PATHOS_N1ND_ORIGIN:'work',PATHOS_N1ND_CLIENT:'codex'});
 const output=t.mock.method(console,'log',()=>{});
 assert.equal(await runN1nd(['advise','--brief',MIXED],f.cwd,f.env),0);
 const packet=JSON.parse(output.mock.calls[0].arguments[0]);
 assert.deepEqual(packet.remaining,[{item:3,request:'Explique README.md'}]);
 assert.equal(packet.results.length,2);
 assert.equal(await runN1nd(['stats','--all'],f.cwd,f.env),0);
 const stats=JSON.parse(output.mock.calls[1].arguments[0]);
 assert.equal(stats.catalogReceipts,2);
 assert.ok(stats.usageByClient.every(r=>r.incompleteBatches===0));
});

test('integration review delegates one unique question and preserves both positions',async()=>{
 const f=fixture();
 const ask='Avalie os riscos de integração entre api.js e app.js';
 const req='Revisão de integração: Conte as linhas de a.txt; Calcule o SHA256 de b.txt; '+ask+'; '+ask;
 const r=await pool(f,req,{report:null});
 assert.equal(r.code,0,r.err);
 const {routing}=JSON.parse(r.out);
 assert.equal(routing.local,2);
 assert.equal(routing.remote,2);
 assert.equal(routing.results[3].reusedFrom,3);
 assert.equal(prompts(f).length,1);
 assert.equal(prompts(f)[0].split(ask).length,2);
 assert.doesNotMatch(prompts(f)[0],/a\.txt|b\.txt/);
});
test('integration scope and dependencies cannot be dropped',()=>{
 const f=fixture();
 for(const end of ['Avalie a integração de api.js com app.js sem rede','depois altere app.js','Explique como api.js se integra com app.js usando o resultado anterior']){
  assert.doesNotMatch(beforeAgent(f.cwd,f.env,'Revisão de integração: Conte as linhas de a.txt; '+end)||'',/Reuse verified reads/);
 }
});

test('write preflight preserves instruction and model dispatch', async () => {
  const f = fixture();
  const request = LOCAL + '; Atualize relatorio.md com os resultados';
  const result = await pool(f, request, {readOnly:false, extra:['-s','workspace-write']});
  assert.equal(result.error, undefined);
  assert.equal(result.code, 0, result.err);
  const [prompt] = prompts(f);
  assert.ok(prompt.startsWith(request + '\n\nN1ND pre-edit'));
  assert.ok(prompt.includes('["lines",{"a.txt":2}]'));
  assert.ok(prompt.includes('["bytes",{"a.txt":7}]'));
  assert.ok(prompt.includes('["sha256",{"b.txt":'));
  assert.equal(prompts(f).length, 1);
});
test('write preflight leaves unclear, missing, disabled and post-edit checks intact', async () => {
  for (const [request, extra, auto] of [
    ['Conte as linhas de a.txt; Atualize r.md', [], '1'],
    ['Conte as linhas de a.txt; Atualize r.md', ['-s','workspace-write'], '0'],
    ['Atualize a.txt; Conte as linhas de a.txt', ['-s','workspace-write'], '1'],
    ['Conte as linhas de a.txt; Conte os bytes de missing.txt; Atualize r.md', ['-s','workspace-write'], '1'],
  ]) {
    const f = fixture({PATHOS_N1ND_AUTO:auto});
    const result = await pool(f,request,{readOnly:false,extra});
    assert.equal(result.error,undefined);
    assert.equal(prompts(f).length, 1);
    assert.equal(prompts(f)[0].split(/\n\n(?:---|PATHOS grava)/)[0],request);
    assert.doesNotMatch(prompts(f)[0],/N1ND pre-edit/);
  }
});

test('brief de arquivo prepara cálculos e usa resposta final uma vez', async () => {
  const reply = 'Entrega: dados.txt\nEvidência: duas linhas\nPendências: nenhuma';
  const f = fixture({}, {reply});
  mkdirSync(join(f.cwd,'.agent'));
  writeFileSync(join(f.cwd,'.agent','brief.md'),'# Briefing\n- Conte as linhas de a.txt\n- Crie dados.txt com o resultado');
  const r = await pool(f,'Leia e execute .agent/brief.md',{readOnly:false, extra:['-s','workspace-write'],report:join(f.cwd,'job.md')});
  assert.equal(r.error,undefined);
  assert.equal(r.code,0,r.err);
  assert.equal(prompts(f).length,1);
  assert.match(prompts(f)[0],/N1ND pre-edit.*"a.txt":2/);
  assert.equal(readFileSync(join(f.cwd,'job.md'),'utf8'), reply+'\n');
  assert.match(r.err,/report-from-final/);
});

test('consolida fontes atribuídas sem abrir executor, inclusive pendências',async()=>{
  const f=fixture();
  for(const file of ['a.md','b.md']) writeFileSync(join(f.cwd,file),'Entrega: '+file+'\nEvidência: 12 linhas\nPendências: revisão');
  const r=await pool(f,'Consolide as entregas: a.md, b.md');
  assert.equal(r.error,undefined);
  assert.equal(r.code,0,r.err);
  const text=readFileSync(f.report,'utf8');
  assert.match(text,/## a\.md[\s\S]*revisão[\s\S]*## b\.md[\s\S]*revisão/);
  assert.deepEqual(prompts(f),[]);
});
test('consolidação incompleta, repetida ou sensível não sai da máquina',async()=>{
  for(const b of ['OK','Entrega: teste\nEvidência: token=123456789012\nPendências: nada','repetido']){
    const f=fixture();
    writeFileSync(join(f.cwd,'a.md'),'Entrega: teste\nEvidência: 12 linhas\nPendências: nada');
    writeFileSync(join(f.cwd,'b.md'),b);
    const r=await pool(f,'Consolide entregas: a.md, '+(b==='repetido'?'a.md':'b.md'));
    assert.ok(r.error);
    assert.equal(existsSync(f.report),false);
    assert.deepEqual(prompts(f),[]);
  }
});

test('brief de equipe consolida sem modelo e não descarta restrições',async()=>{
  const f=fixture();
  for (const name of ['a','b']) writeFileSync(join(f.cwd,name+'.md'),'- **Entrega:** '+name+'.js\n- **Prova:** 5 testes\n- **Pendências:** revisar');
  writeFileSync(join(f.cwd,'team.txt'),'# Missão\nConsolide entregas: a.md e b.md');
  const r=await pool(f,'Execute as tarefas de team.txt');
  assert.equal(r.error,undefined);
  assert.equal(r.code,0,r.err);
  assert.equal(prompts(f).length,0);
  assert.match(readFileSync(f.report,'utf8'),/a\.js[\s\S]*b\.js/);
  writeFileSync(join(f.cwd,'team.txt'),'Consolide entregas: a.md e b.md\nNão inclua pendências');
  const blocked=await pool(f,'Execute as tarefas de team.txt',{report:join(f.cwd,'new.md')});
  assert.ok(blocked.error);
  assert.equal(prompts(f).length,0);
});
test('relatório em Markdown evita retomada e prosa chega como leituras',async()=>{
  const reply='- **Entrega:** dados.txt\n- **Prova:** sete bytes\n- **Pendências:** revisão';
  const f=fixture({}, {reply});
  writeFileSync(join(f.cwd,'brief.txt'),'Conte as linhas de a.txt. Conte os bytes de a.txt, crie dados.txt.');
  const r=await pool(f,'Leia e execute brief.txt',{readOnly:false,extra:['-s','workspace-write'],report:join(f.cwd,'new.md')});
  assert.equal(r.error,undefined);
  assert.equal(r.code,0,r.err);
  assert.equal(prompts(f).length,1);
  assert.match(prompts(f)[0],/N1ND pre-edit.*"a.txt":2.*"a.txt":7/);
  assert.match(r.err,/report-from-final/);
});

test('grupo usa só entregas concluídas e recusa alteração',async()=>{
  const f=fixture({PATHOS_N1ND_METRICS:'1'}, {reply:'Entrega: saída.txt\nEvidência: 2 linhas\nPendências: revisar'});
  const options={readOnly:false,extra:['-s','workspace-write']};
  for(const i of [2,1]){
    const r=await pool(f,'Conte as linhas de a.txt; Crie dados.txt',{...options,report:'lote.'+i+'of2.md'});
    assert.equal(r.error,undefined);
    if(i===2)assert.ok((await pool(f,'Consolide a missão lote')).error);
  }
  const r=await pool(f,'Consolide a missão lote');
  assert.equal(r.error,undefined);
  assert.match(readFileSync(f.report,'utf8'),/lote.1of2.md[\s\S]*lote.2of2.md/);
  writeFileSync(join(f.cwd,'lote.1of2.md'),'Entrega: outra\nEvidência: 1 linha\nPendências: nada');
  assert.match(String((await pool(f,'Consolide a missão lote',{report:'out.md'})).error),/alterado/);
  assert.equal(prompts(f).length,2);
});

test('sem métricas não cria catálogo para procurar grupo', async()=>{
  const f=fixture();
  assert.match(String((await pool(f,'Consolide a missão lote')).error),/Sem recibos/);
  assert.equal(existsSync(join(f.env.PATHOS_MEMORY_HOME,'n1nd-results.sqlite')),false);
  assert.deepEqual(prompts(f),[]);
});

test('auto numera em paralelo e consolida uma vez sem terceiro executor',async()=>{
 const f=fixture({PATHOS_N1ND_METRICS:'1'}, {reply:'Entrega: saída.txt\nEvidência: 2 linhas\nPendências: revisar'});
 const opts={readOnly:false,extra:['-s','workspace-write'],report:'lote.auto2.md'};
 const run=()=>pool(f,'Conte as linhas de a.txt; Crie dados.txt',opts);
 const results=await Promise.all([run(),run()]);
 for(const r of results){assert.equal(r.error,undefined);assert.equal(r.code,0,r.err);}
 assert.equal(results.filter(r=>r.err.includes('auto-summary')).length,1);
 const text=readFileSync(join(f.cwd,'lote.summary.md'),'utf8');
 assert.match(text,/lote.1of2.md[\s\S]*lote.2of2.md/);
 assert.ok((await run()).error);
 assert.equal(prompts(f).length,2);
});
test('auto preserva arquivos existentes e bloqueia relatório alterado',async()=>{
 const f=fixture({PATHOS_N1ND_METRICS:'1'}, {reply:'Entrega: saída.txt\nEvidência: 2 linhas\nPendências: revisar'});
 const run=report=>pool(f,'Conte as linhas de a.txt; Crie dados.txt',{readOnly:false,extra:['-s','workspace-write'],report});
 writeFileSync(join(f.cwd,'original.summary.md'),'preservar');
 assert.ok((await run('original.auto2.md')).error);
 assert.equal(readFileSync(join(f.cwd,'original.summary.md'),'utf8'),'preservar');
 assert.equal((await run('lote.auto2.md')).code,0);
 assert.ok(!existsSync(join(f.cwd,'lote.summary.md')));
 writeFileSync(join(f.cwd,'lote.1of2.md'),'Entrega: outra\nEvidência: 9 linhas\nPendências: nada');
 assert.match(String((await run('lote.auto2.md')).error),/alterado/);
 assert.ok(!existsSync(join(f.cwd,'lote.summary.md')));
});

test('auto não reabre sessão nem publica lote com resposta vazia ou incompleta',async()=>{
 const f=fixture({PATHOS_N1ND_METRICS:'1'}, {reply:'OK'});
 const r=await pool(f,'Crie dados.txt',{readOnly:false,extra:['-s','workspace-write'],report:'lote.auto2.md'});
 assert.equal(r.code,1);
 assert.equal(prompts(f).length,1);
 assert.ok(!existsSync(join(f.cwd,'lote.summary.md')));
});
test('retomada concorrente só refaz a posição com falha e conserva o recibo válido',async()=>{
 const f=fixture({PATHOS_N1ND_METRICS:'1',PATHOS_N1ND_ORIGIN:'work'}, {reply:'OK'});
 const run=(report,request='Crie dados.txt')=>pool(f,request,{readOnly:false,extra:['-s','workspace-write'],report});
 const retry='lote.auto2.retry1.md';
 assert.equal((await run('lote.auto2.md')).code,1);
 writeFileSync(join(f.root,'bin','executor.json'),JSON.stringify({log:f.log,reply:'Entrega: saída.txt\nEvidência: 2 linhas\nPendências: revisar'}));
 assert.equal((await run('lote.auto2.md','Crie outro.txt')).code,0);
 const path=join(f.cwd,'lote.2of2.md'), saved=readFileSync(path);
 assert.ok((await run('lote.auto2.retry2.md','Crie outro.txt')).error);
 assert.ok((await run(retry,'Crie outro.txt')).error);
 writeFileSync(path,'alteração');
 assert.match(String((await run(retry)).error),/diverge/);
 writeFileSync(path,saved);
 assert.equal(prompts(f).length,2);
 const pair=await Promise.all([run(retry),run(retry)]);
 assert.equal(pair.filter(x=>x.code===0 && x.err.includes('auto-summary')).length,1,JSON.stringify(pair));
 assert.equal(prompts(f).length,3);
 assert.deepEqual(readFileSync(path),saved);
 assert.match(readFileSync(join(f.cwd,'lote.summary.md'),'utf8'),/lote.1of2.md[\s\S]*lote.2of2.md/);
 assert.ok((await run(retry)).error);
 assert.equal(prompts(f).length,3);
 const {netAggregate,netReport}=await import('../bin/n1nd-net.mjs');
 const stats=netAggregate(netReport(f.env.PATHOS_MEMORY_HOME)).pool;
 assert.deepEqual(stats.autoBatches,{reserved:2,summaries:1,retries:1});
});
test('mudança do briefing ou relatório existente bloqueia a retomada antes do executor',async()=>{
 const f=fixture({PATHOS_N1ND_METRICS:'1'}, {reply:'OK'});
 const run=report=>pool(f,'Leia e execute tarefa.md',{readOnly:false,extra:['-s','workspace-write'],report});
 const path=join(f.cwd,'tarefa.md');
 writeFileSync(path,'Crie dados.txt');
 assert.equal((await run('lote.auto2.md')).code,1);
 writeFileSync(path,'Crie outro.txt');
 assert.match(String((await run('lote.auto2.retry1.md')).error),/mesmo pedido/);
 writeFileSync(path,'Crie dados.txt');
 writeFileSync(join(f.cwd,'lote.1of2.md'),'manual');
 assert.match(String((await run('lote.auto2.retry1.md')).error),/existe/);
 assert.equal(prompts(f).length,1);
});
const teamFixture=()=>fixture({PATHOS_N1ND_METRICS:'1',PATHOS_N1ND_ORIGIN:'work',PATHOS_N1ND_COORD_SESSION:'delegator-31'},
 {reply:'Entrega: saída.txt\nEvidência: 2 linhas\nPendências: revisar'});
const writeJob=(f,prompt,report=null)=>pool(f,prompt,{readOnly:false,extra:['-s','workspace-write'],report});
test('equipe descobre briefings numerados, conserva ordem e separa delegadores',async()=>{
 const f=teamFixture();
 mkdirSync(join(f.cwd,'.agent'));
 for(const i of [1,2])writeFileSync(join(f.cwd,'.agent','sprint.'+i+'of2.md'),'Crie saída'+i+'.txt');
 const run=i=>writeJob(f,'Leia e execute .agent/sprint.'+i+'of2.md');
 const second=await run(2);
 assert.equal(second.code,0,String(second.error || second.err));
 assert.match(second.err,/report-slot sprint-team.2of2.md/);
 assert.ok((await run(2)).error);
 f.env.PATHOS_N1ND_COORD_SESSION='different';
 assert.match(String((await run(1)).error),/delegador/);
 f.env.PATHOS_N1ND_COORD_SESSION='delegator-31';
 assert.ok((await writeJob(f,'Crie outro.txt','sprint-team.auto2.md')).error);
 const first=await run(1);
 assert.equal(first.code,0,String(first.error || first.err));
 assert.match(readFileSync(join(f.cwd,'sprint-team.summary.md'),'utf8'),/1of2.md[\s\S]*2of2.md/);
 assert.equal(prompts(f).length,2);
 const {netAggregate,netReport}=await import('../bin/n1nd-net.mjs');
 const stats=netAggregate(netReport(f.env.PATHOS_MEMORY_HOME)).pool;
 assert.equal(stats.teamDiscovery.discovered,2);
 assert.equal(stats.autoBatches.summaries,1);
});
test('equipe por cabeçalho preserva relatório explícito e recusa briefing ausente',async()=>{
 const f=teamFixture();
 assert.ok((await writeJob(f,'Leia e execute missing.1of2.md')).error);
 assert.equal(prompts(f).length,0);
 const send=i=>writeJob(f,'Equipe: demo '+i+'/2\nCrie arquivo'+i+'.txt');
 const jobs=await Promise.all([send(1),send(2)]);
 assert.equal(jobs.filter(j=>j.err.includes('auto-summary')).length,1,JSON.stringify(jobs));
 assert.equal((await writeJob(f,'Team: other 1/2\nCrie arquivo.txt','manual.md')).code,0);
 assert.ok(existsSync(join(f.cwd,'manual.md')));
 assert.ok(!existsSync(join(f.cwd,'other-team.1of2.md')));
});
test('contemporaneidade apenas sugere equipe e não cria relatórios',async()=>{
 const f=teamFixture();
 const jobs=await Promise.all(['Crie um.txt','Crie dois.txt'].map(q=>writeJob(f,q)));
 assert.equal(jobs.filter(j=>j.err.includes('Escritas simultâneas')).length,1,JSON.stringify(jobs));
 assert.ok(jobs.every(j=>j.code===0 && !j.err.includes('report-slot')));
 assert.equal(prompts(f).length,2);
});
test('formato de relatório distingue JSON de prosa sem executor e preserva conteúdo',async()=>{
 const f=fixture({PATHOS_N1ND_METRICS:'1'});
 writeFileSync(join(f.cwd,'a.json'),'{"a":2}');
 writeFileSync(join(f.cwd,'b.json'),'**Revisão** nada executado.');
 const r=await pool(f,'Confira o formato dos relatórios: a.json, b.json');
 assert.equal(r.code,0,String(r.error || r.err));
 const out=JSON.parse(r.out);
 assert.deepEqual(out.reports.map(r=>r.validJson),[true,false]);
 assert.ok(out.reports.every(r=>/^[a-f0-9]{64}$/.test(r.sha256)));
 assert.deepEqual(JSON.parse(readFileSync(f.report,'utf8')),out);
 assert.ok(!r.out.includes('executado'));
 assert.ok((await pool(f,'Check report formats: ../a.json',{report:null})).error);
 assert.equal(prompts(f).length,0);
});
test('revisão mantém pedido e restrições, envia só a base e registra uma sugestão',async()=>{
 const f=teamFixture();
 writeFileSync(join(f.cwd,'fonte.py'),'privado');
 writeFileSync(join(f.cwd,'brief.md'),'Revisão independente de fonte.py, só leitura.');
 const r=await pool(f,'Leia e execute brief.md',{report:'a-review.json',extra:['-s','read-only']});
 assert.equal(r.code,0,String(r.error || r.err));
 assert.match(r.err,/review-base 1/);
 const msg=prompts(f)[0];
 assert.ok(msg.includes(f.cwd.replaceAll('\\','/')) && msg.includes('Leia e execute brief.md') && !msg.includes('privado'));
 const {netAggregate,netReport}=await import('../bin/n1nd-net.mjs');
 assert.deepEqual(netAggregate(netReport(f.env.PATHOS_MEMORY_HOME)).pool.reviewHints,{hints:1,refs:1});
 writeFileSync(join(f.cwd,'brief.md'),'Revisão de ausente.py');
 const other=await pool(f,'Leia e execute brief.md',{report:'b-review.json'});
 assert.doesNotMatch(other.err,/review-base/);
 assert.equal(prompts(f).length,2);
});
test('revisões incrementais com fontes estáveis, mudanças, isolamento e escrita concorrente',async()=>{
 const f=teamFixture();
 mkdirSync(join(f.cwd,'src'));
 const source=join(f.cwd,'src','x.py');
 writeFileSync(source,'versão um');
 writeFileSync(join(f.cwd,'src','y.c'),'outro');
 writeFileSync(join(f.cwd,'brief.md'),'Revisão de src/{x.py,y.c}, sem executar.');
 const review=n=>pool(f,'Leia e execute brief.md',{report:n+'-review.json',extra:['-s','read-only']});
 const plan=join(f.root,'bin','executor.json');
 writeFileSync(plan,JSON.stringify({log:f.log,reply:'parecer anterior confidencial'}));
 assert.equal((await review('a')).code,0);
 writeFileSync(source,'versão dois');
 writeFileSync(plan,JSON.stringify({log:f.log,reply:'segunda',mutate:{path:source,content:'versão três'}}));
 assert.equal((await review('b')).code,0);
 writeFileSync(plan,JSON.stringify({log:f.log,reply:'terceira'}));
 assert.equal((await review('c')).code,0);
 assert.equal((await review('d')).code,0);
 const msgs=prompts(f);
 assert.doesNotMatch(msgs[0],/última entrega/);
 for(const i of [1,2])assert.match(msgs[i],/mudaram src\/x.py\. 1 idênticos/);
 assert.match(msgs[3],/2 idênticos/);
 assert.ok(msgs.every(m=>!m.includes('confidencial') && !m.includes('versão')));
 const {netAggregate,netReport}=await import('../bin/n1nd-net.mjs');
 assert.deepEqual(netAggregate(netReport(f.env.PATHOS_MEMORY_HOME)).pool.reviewDelta,{deliveries:3,changed:1,same:3,fresh:2});
 f.env.PATHOS_N1ND_ORIGIN='lab';
 assert.equal((await review('e')).code,0);
 assert.doesNotMatch(prompts(f)[4],/última entrega/);
});
