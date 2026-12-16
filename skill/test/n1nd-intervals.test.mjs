import test from 'node:test';
import assert from 'node:assert/strict';
import { nativeIntervals } from '../bin/n1nd-intervals.mjs';

const P = 'a'.repeat(64);
const Q = 'b'.repeat(64);
const J = 'c'.repeat(64);
const smp = (at, n, o = {}) => ({ parent: P, project: J, at, n, model: 'm', client: 'codex', source: 'native-codex', ...o });
const run = (id, started, ended, o = {}) => ({ id, parent: P, project: J, started, ended, state: 'exit-ok', attempts: 1, tokens: 40, missing: 0, coverage: 'pending', ...o });

test('intervalo valido soma run, tentativas e tokens', () => {
  const out = nativeIntervals([run('r1', 110, 190)], [smp(100, 10), smp(200, 100)]);
  assert.deepEqual(out, [{ project: J, client: 'codex', windows: 1, runs: 1, attempts: 1, observedTokens: 90, streamTokens: 40 }]);
});

test('sem run completo dentro nao ha intervalo', () => {
  assert.deepEqual(nativeIntervals([], [smp(100, 10), smp(200, 100)]), []);
});

test('limites exatos, tempo/contador nao crescentes e fonte divergente rejeitam', () => {
  const r = [run('r1', 110, 190)];
  assert.deepEqual(nativeIntervals([run('r1', 100, 190)], [smp(100, 10), smp(200, 100)]), []);
  assert.deepEqual(nativeIntervals([run('r1', 110, 200)], [smp(100, 10), smp(200, 100)]), []);
  assert.deepEqual(nativeIntervals(r, [smp(100, 10), smp(100, 20)]), []);
  assert.deepEqual(nativeIntervals(r, [smp(100, 10), smp(200, 10)]), []);
  assert.deepEqual(nativeIntervals(r, [smp(100, 10), smp(200, 50, { model: 'x' })]), []);
  assert.deepEqual(nativeIntervals(r, [smp(100, 10), smp(200, 50, { source: 'native-claude' })]), []);
});

test('reset e overlap so voltam a valer acima do high water', () => {
  const r = [run('r1', 410, 490)];
  const out = nativeIntervals(r, [smp(100, 100), smp(200, 5), smp(300, 50), smp(400, 120), smp(500, 150)]);
  assert.equal(out.length, 1);
  assert.equal(out[0].observedTokens, 30);
});

test('conflitos: run cruzando, falha, outro projeto, sem fim, missing, outra cobertura', () => {
  const s = [smp(100, 10), smp(200, 100)];
  const ok = run('r1', 110, 190);
  for (const bad of [
    run('x', 50, 150), run('x', 150, 250), run('x', 120, 130, { state: 'failed' }),
    run('x', 120, 130, { project: Q }), run('x', 120, null), run('x', 120, 130, { missing: 1 }),
    run('x', 120, 130, { coverage: 'covered' }), run('r1', 120, 130),
  ]) assert.deepEqual(nativeIntervals([ok, bad], s), [], JSON.stringify(bad));
  assert.equal(nativeIntervals([ok, run('x', 120, 130, { parent: Q })], s).length, 1);
  assert.equal(nativeIntervals([ok, run('x', 300, 400, { state: 'failed' })], s).length, 1);
});

test('nao altera entrada e agrega por projeto e cliente', () => {
  const runs = [run('r1', 110, 190), run('r2', 310, 390)];
  const samples = [smp(100, 10), smp(200, 100), smp(300, 100), smp(400, 130)];
  const copy = JSON.stringify([runs, samples]);
  const out = nativeIntervals(runs, samples);
  assert.equal(JSON.stringify([runs, samples]), copy);
  assert.deepEqual(out.map((x) => [x.runs, x.attempts, x.observedTokens, x.streamTokens]), [[2, 2, 120, 80]]);
  assert.deepEqual(Object.keys(out[0]).sort(), ['attempts', 'client', 'observedTokens', 'project', 'runs', 'streamTokens', 'windows']);
});

import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { markOrigin, netReport, netAggregate } from '../bin/n1nd-net.mjs';

test('joins native samples only on demand and preserves unknown savings and scope', () => {
  const root=mkdtempSync(join(tmpdir(),'n1interval-'));
  const id=createHash('sha256').update('project:sample').digest('hex');
  const db=new DatabaseSync(join(root,'n1nd-results.sqlite'));
  const usage=new DatabaseSync(join(root,'state.sqlite'));
  try {
    db.exec('CREATE TABLE runs(id,parent,project,client,started,ended,state,attempts,tokens,missing,coverage,coord)');
    db.prepare("INSERT INTO runs VALUES('r',?,?,'claude',110,190,'exit-ok',2,47,0,'pending',NULL)").run(P,id);
    usage.exec('CREATE TABLE usage(project,seq,payload)');
    for(const at of [100,200])usage.prepare("INSERT INTO usage VALUES('sample',?,?)").run(at,JSON.stringify({
      session:P,measuredAt:new Date(at).toISOString(),totalTokens:at*3,currentModel:'model',client:'codex',source:'native-codex'
    }));
    const inspect=()=>netAggregate(netReport(root,undefined,new Set(),null,nativeIntervals));
    assert.equal(inspect().pool.nativeIntervals.windows,0);
    markOrigin(root,id,'work');
    assert.equal(netAggregate(netReport(root)).pool.nativeIntervals,undefined);
    const report=inspect();
    assert.equal(report.coverage.unavailable,0);
    assert.equal(report.pool.nativeIntervals.observedTokens,300);
    assert.equal(report.pool.nativeIntervals.streamTokens,47);
    assert.equal(report.pool.nativeIntervals.attempts,2);
    assert.equal(report.usd.net,null);
    assert.equal(report.pool.netTokens,null);
    assert.equal(db.prepare('SELECT coverage FROM runs').get().coverage,'pending');
    assert.equal(netAggregate(netReport(root,undefined,new Set([id]),null,nativeIntervals)).pool.nativeIntervals.windows,0);
    db.prepare("INSERT INTO runs VALUES('x',?,?,'claude',111,120,'exit-ok',1,8,0,'pending',NULL)").run(P,Q);
    assert.equal(inspect().pool.nativeIntervals.windows,0);
    assert.equal(inspect().pool.externalIntervals.windows,0);
    db.exec("DELETE FROM runs WHERE id='x'");
    usage.exec("UPDATE usage SET project='other'");
    assert.equal(inspect().pool.externalIntervals.observedTokens,300);
    assert.equal(inspect().pool.nativeIntervals.windows,0);
    assert.equal(inspect().tokens.net,null);
    assert.equal(inspect().pool.coordination.observedTokens,null);
    markOrigin(root,createHash('sha256').update('project:other').digest('hex'),'lab');
    assert.equal(inspect().pool.externalIntervals.windows,0);
  } finally {db.close();usage.close();}
});

test("external observations stay apart and never split across destinations",()=>{
  const rows=[run("a",101,114,{project:Q}),run("b",120,190,{project:Q})];
  const readings=[smp(100,10),smp(200,150)];
  const allow=(target,source)=>target===Q && source===J;
  assert.deepEqual(nativeIntervals(rows,readings),[]);
  const [g]=nativeIntervals(rows,readings,allow);
  assert.equal(g.external,true);
  assert.equal(g.runs,2);
  assert.equal(g.observedTokens,140);
  assert.equal(g.project,Q);
  assert.deepEqual(nativeIntervals(rows,[readings[0],smp(200,150,{project:P})],allow),[]);
  for(const change of [{missing:1},{state:"failed"},{ended:220},{project:J},{coverage:"team-window"}]){
    assert.deepEqual(nativeIntervals([rows[0],{...rows[1],...change}],readings,allow),[]);
  }
});
