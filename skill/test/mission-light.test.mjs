import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../bin/pathos.mjs', import.meta.url));
const count = '- Count lines in private.cfg';
const discuss = '- Explique reserved.md';
const brief = [count, discuss, count].join('\n');

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'mission-light-'));
  const cwd = join(root, 'work');
  const other = join(root, 'copy');
  for (const dir of [cwd, other]) {
    mkdirSync(dir);
    writeFileSync(join(dir, 'private.cfg'), 'one\ntwo');
  }
  const env = {
    ...process.env, HOME: root, USERPROFILE: root, LOCALAPPDATA: root, APPDATA: root,
    PATHOS_MEMORY_HOME: join(root, 'memory'), PATHOS_N1ND_ORIGIN: 'lab', PATHOS_N1ND_AUTO: '1',
    PATHOS_POOL_CONFIG: join(root, 'accounts.json'), PATHOS_POOL_STATE: join(root, 'state.json'),
    PATHOS_AGY_SCRIPT: join(root, 'absent.py'), PATHOS_USAGE_RATES: join(root, 'rates.json'),
    CODEX_HOME: join(root, 'codex'), CLAUDE_CONFIG_DIR: join(root, 'claude'),
  };
  const plans = join(env.PATHOS_MEMORY_HOME, 'missions', 'plans');
  const invoke = (dir, ...args) => spawnSync(process.execPath,
    [cli, 'mission', 'plan', ...args],
    { cwd: dir, env, encoding: 'utf8', windowsHide: true, timeout: 30_000 });
  const run = (dir, request, ...flags) => invoke(dir, request, '--light', ...flags);
  return { cwd, other, plans, run, invoke, env };
}

function compact(result) {
  assert.equal(result.status, 0, result.error?.message ?? result.stderr);
  const raw = result.stdout.trim();
  const parsed = JSON.parse(raw);
  assert.equal(raw, JSON.stringify(parsed));
  return parsed;
}

function refused(result) {
  assert.ifError(result.error);
  assert.ok(result.status > 0, result.stdout);
  assert.doesNotMatch(result.stdout, /"verified"\s*:\s*true|"protocol"\s*:\s*"L1GHT/);
}

test('light emits one answer per value and keeps sanitized receipts only on disk', () => {
  const { cwd, plans, run } = fixture();
  for (const flags of [[], ['--json']]) {
    const packet = compact(run(cwd, brief, ...flags));
    const { id } = packet;
    assert.match(id, /^[a-f0-9-]{36}$/i);
    assert.deepEqual(packet, {
      protocol: 'L1GHT/1.0', id,
      routing: {
        local: 2, pending: 1,
        results: [{ item: 1, ref: '@1', answer: { 'private.cfg': 2 } }, { item: 3, ref: '@1' }],
        remaining: [{ item: 2, request: 'Explique reserved.md' }],
      },
    });
    const raw = readFileSync(join(plans, id + '.json'), 'utf8');
    assert.doesNotMatch(raw, /private\.cfg|reserved\.md|Count lines|Explique|"answer"|"refs"/);
    const { routing } = JSON.parse(raw);
    assert.deepEqual(routing.remaining, [{ item: 2 }]);
    assert.deepEqual(routing.results.map(r => r.item), [1, 3]);
    for (const { receipt } of routing.results) {
      assert.equal(receipt.route, 'local');
      assert.match(receipt.answerSha256, /^[a-f0-9]{64}$/);
    }
  }
});

test('light accepts repeated --line and verifies across both input formats', () => {
  const { cwd, run, invoke } = fixture();
  const lines = brief.split('\n').flatMap(line => ['--line', line.slice(2)]);
  const packet = compact(invoke(cwd, '--light', ...lines, '--json'));
  const multiline = compact(run(cwd, brief));
  assert.deepEqual(packet.routing, multiline.routing);
  assert.deepEqual(compact(run(cwd, brief, '--verify-plan', packet.id)), { verified: true, id: packet.id });
  assert.deepEqual(compact(invoke(cwd, '--light', ...lines, '--verify-plan', multiline.id)),
    { verified: true, id: multiline.id });
  for (const size of [2, 12]) {
    const flags = Array(size).fill(['--line', 'Explain b.md']).flat();
    assert.equal(compact(invoke(cwd, '--light', ...flags)).routing.pending, size);
  }
});

test('light counts YAML alongside MJS and keeps YAML limited to metadata', () => {
  const { cwd, plans, invoke } = fixture();
  mkdirSync(join(cwd, 'docs'));
  mkdirSync(join(cwd, 'skill/bin'), { recursive: true });
  const body = 'name: private-marker\r\nunits: []';
  for (const name of ['docs/system-map.yml', 'copy.yaml']) writeFileSync(join(cwd, name), body);
  writeFileSync(join(cwd, 'skill/bin/mission.mjs'), 'export {};\n');
  const flags = ['--light', '--line', 'Conte as linhas de docs/system-map.yml',
    '--line', 'Conte as linhas de skill/bin/mission.mjs'];
  const { id, routing } = compact(invoke(cwd, ...flags));
  assert.equal(routing.local, 2);
  assert.deepEqual(routing.results.map(r => r.answer), [{ 'docs/system-map.yml': 2 }, { 'skill/bin/mission.mjs': 1 }]);
  assert.doesNotMatch(readFileSync(join(plans, id + '.json'), 'utf8'), /private-marker/);
  assert.deepEqual(compact(invoke(cwd, ...flags, '--verify-plan', id)), { verified: true, id });
  const yaml = ['--light', '--line', 'Calcule o SHA256 de copy.yaml', '--line'];
  const pair = compact(invoke(cwd, ...yaml, 'Conte as linhas de copy.yaml'));
  assert.deepEqual(pair.routing.results.map(r => r.answer), [
    { 'copy.yaml': createHash('sha256').update(body).digest('hex') }, { 'copy.yaml': 2 },
  ]);
  for (const request of ['Liste as chaves JSON de copy.yaml', 'Compare byte a byte docs/system-map.yml e copy.yaml',
    'Localize "name" em copy.yaml']) refused(invoke(cwd, ...yaml, request));
});

test('light rejects mixed, malformed or out-of-range --line requests', () => {
  const { cwd, invoke } = fixture();
  const pair = ['--line', count.slice(2), '--line', discuss.slice(2)];
  refused(invoke(cwd, ...pair));
  refused(invoke(cwd, '--light', brief, ...pair));
  refused(invoke(cwd, '--light', ...pair.slice(0, 2)));
  refused(invoke(cwd, '--light', ...Array(13).fill(pair.slice(0, 2)).flat()));
  for (const invalid of [' ', 'Explain b.md\r', 'Explain b.md\n' + count]) {
    refused(invoke(cwd, '--light', ...pair, '--line', invalid));
  }
});

test('light verifies the exact folder, request, order and source even when the answer stays equal', () => {
  const { cwd, other, plans, run } = fixture();
  const { id } = compact(run(cwd, brief));
  const file = join(plans, id + '.json');
  const original = readFileSync(file, 'utf8');
  const verify = (dir, input) => run(dir, input, '--verify-plan', id);
  assert.deepEqual(compact(verify(cwd, brief)), { verified: true, id });
  refused(verify(other, brief));
  refused(verify(cwd, brief.replace('reserved.md', 'another.md')));
  refused(verify(cwd, [count, count, discuss].join('\n')));
  writeFileSync(join(cwd, 'private.cfg'), 'abc\ndef');
  refused(verify(cwd, brief));
  assert.deepEqual(readdirSync(plans), [id + '.json']);
  assert.equal(readFileSync(file, 'utf8'), original);
});

test('light refuses missing routing, unknown plan IDs and changed receipts', () => {
  const { cwd, plans, run } = fixture();
  const request = [count, count].join('\n');
  const { id } = compact(run(cwd, request));
  refused(run(cwd, count));
  refused(run(cwd, request, '--verify-plan', '11111111-2222-4333-8444-555555555555'));
  const file = join(plans, id + '.json');
  const plan = JSON.parse(readFileSync(file, 'utf8'));
  plan.routing.results[1].receipt.answerSha256 = '0'.repeat(64);
  writeFileSync(file, JSON.stringify(plan));
  refused(run(cwd, request, '--verify-plan', id));
  assert.deepEqual(readdirSync(plans), [id + '.json']);
});

test('L1GHT counts JANITOR once per delivered reference, never during verification', () => {
  const { cwd, env, run } = fixture();
  env.PATHOS_N1ND_CLIENT = 'claude';
  env.PATHOS_N1ND_METRICS = '1';
  env.PATHOS_JANITOR_HOME = join(cwd, 'receipts');
  const call = (...args) => compact(spawnSync(process.execPath, [cli, ...args],
    { cwd, env, encoding: 'utf8', windowsHide: true, timeout: 30000 }));
  mkdirSync(join(cwd, '.pathos'));
  writeFileSync(join(cwd, '.pathos/janitor.json'), JSON.stringify({
    version: 1, documents: [{ target: 'guide.md', sources: ['facts.md'] }],
  }));
  for (const name of ['guide.md', 'facts.md']) writeFileSync(join(cwd, name), 'The limit is 7 items.');
  call('janitor', 'enable');
  const input = ['- Janitor status', '- Status do JANITOR', discuss].join('\n');
  const packet = compact(run(cwd, input));
  assert.equal(packet.routing.results[1].ref, '@1');
  assert.ok(compact(run(cwd, input, '--verify-plan', packet.id)).verified);
  refused(run(cwd, input.replace('reserved','other'), '--verify-plan', packet.id));
  const stats = call('n1nd', 'stats');
  assert.deepEqual(stats.janitorUsage, [{ client: 'claude', channel: 'light', n: 1 }]);
  assert.equal(stats.advice.light.checks, 1);
});
