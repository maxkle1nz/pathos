import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareMixedLight, finalizeMixedLight } from '../bin/mission-plan.mjs';
import { runPool } from '../bin/pool.mjs';

const local = '- Count lines in private.cfg';
const ask = '- Explique reserved.md';
const mixedList = [local, ask].join('\n');

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'n1nd-mixed4-'));
  const cwd = join(root, 'work');
  mkdirSync(cwd);
  writeFileSync(join(cwd, 'private.cfg'), 'one\ntwo');
  const env = {
    ...process.env, HOME: root, USERPROFILE: root, LOCALAPPDATA: root, APPDATA: root,
    PATHOS_MEMORY_HOME: join(root, 'memory'), PATHOS_N1ND_ORIGIN: 'lab', PATHOS_N1ND_AUTO: '1',
    PATHOS_N1ND_METRICS: '0',
    PATHOS_POOL_CONFIG: join(root, 'accounts.json'), PATHOS_POOL_STATE: join(root, 'state.json'),
    PATHOS_AGY_SCRIPT: join(root, 'absent.py'), PATHOS_USAGE_RATES: join(root, 'rates.json'),
    CODEX_HOME: join(root, 'codex'), CLAUDE_CONFIG_DIR: join(root, 'claude'),
  };
  return { root, cwd, env, home: env.PATHOS_MEMORY_HOME };
}

const reply = answers => JSON.stringify({ answers });

test('prepare sends only the pending simple question, never the local request or answer', async () => {
  const { cwd, env } = fixture();
  const prepared = await prepareMixedLight(mixedList, { cwd, env });
  assert.ok(prepared);
  assert.deepEqual(prepared.ids, [2]);
  assert.match(prepared.prompt, /Explique reserved\.md/);
  assert.doesNotMatch(prepared.prompt, /private\.cfg|Count lines/);
  assert.equal(prepared.prompt.split('\n').filter(line => line.startsWith('[{')).length, 1);
});

test('prepare declines every request that is not a mixed list of simple questions', async () => {
  const { cwd, env } = fixture();
  const cases = [
    [local, '- Count lines in private.cfg'].join('\n'),      // fully local: pure local mission stays untouched
    [ask, '- Leia README.md'].join('\n'),                    // nothing local
    [local, '- Count lines in missing.cfg'].join('\n'),      // refused local read is not a model question
    [local, '- Refatore app.js e rode os testes'].join('\n'), // free-form instruction
    [local, '- List JSON keys in private.cfg'].join('\n'),   // catalog read that stays with the agent
    local,                                                   // single line
    Array.from({ length: 13 }, () => ask).join('\n'),        // over 12
  ];
  for (const input of cases) assert.equal(await prepareMixedLight(input, { cwd, env }), null, input);
});

test('finalize merges model answers and local refs in the original item order', async () => {
  const { cwd, env, home } = fixture();
  const list = [ask, local, '- Explique other.md', local].join('\n');
  const prepared = await prepareMixedLight(list, { cwd, env });
  assert.deepEqual(prepared.ids, [1, 3]);
  const done = await finalizeMixedLight(home, prepared, reply([
    { id: 3, answer: 'terceira' }, { id: 1, answer: 'primeira' },
  ]), { env });
  const packet = JSON.parse(done.text);
  assert.equal(packet.protocol, 'L1GHT/1.0');
  assert.deepEqual(packet.routing.results, [
    { item: 1, source: 'model', answer: 'primeira' },
    { item: 2, ref: '@1', answer: { 'private.cfg': 2 } },
    { item: 3, source: 'model', answer: 'terceira' },
    { item: 4, ref: '@1' },
  ]);
  assert.equal(packet.routing.local, 2);
  assert.equal(packet.routing.remote, 2);
  assert.equal(packet.routing.pending, 0);
  assert.equal(done.resultSha256, packet.resultSha256);
  const saved = readFileSync(join(home, 'missions', 'plans', packet.id + '.json'), 'utf8');
  assert.doesNotMatch(saved, /primeira|terceira|private\.cfg|"answer"\s*:/);
  await done.count();
});

test('finalize rejects missing, duplicate, unexpected and malformed model output', async () => {
  const { cwd, env, home } = fixture();
  const list = [local, ask, '- Explique other.md'].join('\n');
  const bad = [
    reply([{ id: 2, answer: 'só uma' }]),                                              // missing id 3
    reply([{ id: 2, answer: 'a' }, { id: 2, answer: 'b' }, { id: 3, answer: 'c' }]),   // duplicate
    reply([{ id: 2, answer: 'a' }, { id: 3, answer: 'c' }, { id: 1, answer: 'x' }]),   // local id forged
    reply([{ id: 2, answer: 'a' }, { id: 4, answer: 'c' }]),                           // unknown id
    reply([{ id: '2', answer: 'a' }, { id: 3, answer: 'c' }]),                         // id not an integer
    reply([{ id: 2, answer: '  ' }, { id: 3, answer: 'c' }]),                          // empty answer
    reply([{ id: 2, answer: 'a', extra: 1 }, { id: 3, answer: 'c' }]),                 // extra field
    reply([{ id: 2, answer: 7 }, { id: 3, answer: 'c' }]),                             // answer not text
    JSON.stringify({ answers: [], extra: true }),                                      // extra top-level key
    JSON.stringify([{ id: 2, answer: 'a' }, { id: 3, answer: 'c' }]),                  // bare array
    'não é json', '', '   ',
  ];
  for (const output of bad) {
    const prepared = await prepareMixedLight(list, { cwd, env });
    await assert.rejects(finalizeMixedLight(home, prepared, output, { env }), undefined, output);
  }
  const prepared = await prepareMixedLight(list, { cwd, env });
  await assert.rejects(finalizeMixedLight(home, prepared, undefined, { env }));
  const fenced = '```json\n' + reply([{ id: 2, answer: 'a' }, { id: 3, answer: 'c' }]) + '\n```';
  assert.ok(await finalizeMixedLight(home, prepared, fenced, { env }));
});

test('finalize refuses to deliver when local content changed after the plan', async () => {
  const { cwd, env, home } = fixture();
  const prepared = await prepareMixedLight(mixedList, { cwd, env });
  writeFileSync(join(cwd, 'private.cfg'), 'one\nTWO');
  await assert.rejects(finalizeMixedLight(home, prepared, reply([{ id: 2, answer: 'ok' }]), { env }),
    /mudou desde o plano/);
});

test('pool refuses an existing report before any model call, and never writes it', async () => {
  const { cwd, env } = fixture();
  const report = join(cwd, 'existing.json');
  writeFileSync(report, 'keep');
  let out = '';
  const sink = { write: chunk => { out += chunk; return true; } };
  await assert.rejects(runPool('codex', ['exec', '-m', 'test-model', mixedList], {
    readOnly: true, report, cwd, env, stdout: sink, stderr: sink, guardInbox: null,
  }), /Relatório já existe/);
  assert.equal(readFileSync(report, 'utf8'), 'keep');
  assert.doesNotMatch(out, /\[pool\] codex na conta/);
});
