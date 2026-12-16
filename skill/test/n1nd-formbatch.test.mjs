import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../bin/pathos.mjs', import.meta.url));

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'n1nd-formbatch-'));
  const cwd = join(root, 'work');
  mkdirSync(cwd);
  writeFileSync(join(cwd, 'a.cfg'), 'one\ntwo');
  writeFileSync(join(cwd, 'b.cfg'), 'one\ntwo\nthree\n');
  const env = {
    ...process.env, PATHOS_POOL_CLAUDE_BIN: join(root,'missing-claude'), PATHOS_POOL_CODEX_BIN: join(root,'missing-codex'), HOME: root, USERPROFILE: root, LOCALAPPDATA: root, APPDATA: root,
    PATHOS_MEMORY_HOME: join(root, 'memory'), PATHOS_N1ND_ORIGIN: 'lab', PATHOS_N1ND_AUTO: '1',
    PATHOS_POOL_CONFIG: join(root, 'accounts.json'), PATHOS_POOL_STATE: join(root, 'state.json'),
    CODEX_HOME: join(root, 'codex'), CLAUDE_CONFIG_DIR: join(root, 'claude'),
  };
  const run = (tool, prompt, report) => {
    const args = tool === 'codex' ? ['exec', '-m', 'offline', prompt] : ['-p', '--model', 'offline', prompt];
    return spawnSync(process.execPath, [cli, 'pool', 'run', tool, '--leitura', '--report', report, '--', ...args],
      { cwd, env, encoding: 'utf8', windowsHide: true, timeout: 30_000 });
  };
  return { root, cwd, env, run, report: name => join(root, name) };
}

const lines = (marker, ...items) => items.map(item => `${marker} ${item}`).join('\n');
const count = 'Count lines in a.cfg';

for (const tool of ['claude', 'codex']) {
  test(`${tool}: independent list with repetition resolves locally with refs and a result hash`, () => {
    const { root, run, report } = fixture();
    const path = report('out.json');
    const r = run(tool, lines('-', count, 'Count lines in b.cfg', count), path);
    assert.equal(r.status, 0, r.stderr);
    const packet = JSON.parse(r.stdout);
    assert.equal(readFileSync(path, 'utf8'), r.stdout);
    assert.equal(packet.protocol, 'L1GHT/1.0');
    assert.equal(packet.routing.pending, 0);
    assert.deepEqual(packet.routing.remaining, []);
    assert.deepEqual(packet.routing.results.map(({ item, ref }) => [item, ref]), [[1, '@1'], [2, '@2'], [3, '@1']]);
    assert.equal(packet.routing.results[0].answer['a.cfg'], 2);
    assert.equal('answer' in packet.routing.results[2], false);
    assert.equal(packet.resultSha256,
      createHash('sha256').update(JSON.stringify(packet.routing.results)).digest('hex'));
    assert.doesNotMatch(JSON.stringify(packet), /receipt/);
    // Plan history never keeps the request text.
    const plans = join(root, 'memory', 'missions', 'plans');
    for (const file of readdirSync(plans)) assert.doesNotMatch(readFileSync(join(plans, file), 'utf8'), /a\.cfg|Count lines/);
  });
}

test('asterisk markers resolve the same way', () => {
  const { run, report } = fixture();
  const r = run('claude', lines('*', count, 'Count lines in b.cfg'), report('star.json'));
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).routing.local, 2);
});

for (const [name, prompt] of [
  ['mixed with a question', lines('-', count, 'Explique a.cfg')],
  ['missing source', lines('-', count, 'Count lines in absent.cfg')],
  ['too long', lines('-', count, 'Count lines in ' + 'x'.repeat(4100))],
  ['one line only', '- ' + count],
  ['thirteen lines', lines('-', ...Array(13).fill(count))],
]) {
  test(`not fully local (${name}): original dispatch is kept, no packet, no report`, () => {
    const { run, report } = fixture();
    const path = report('none.json');
    const r = run('claude', prompt, path);
    assert.doesNotMatch(r.stdout, /L1GHT|resultSha256/);
    assert.equal(existsSync(path), false);
    assert.notEqual(r.status, 0); // falls through to the model flow, which has no account in this sandbox
  });
}

test('existing report is refused and not overwritten', () => {
  const { run, report } = fixture();
  const path = report('exists.json');
  writeFileSync(path, 'keep');
  const r = run('claude', lines('-', count, 'Count lines in b.cfg'), path);
  assert.notEqual(r.status, 0);
  assert.equal(readFileSync(path, 'utf8'), 'keep');
});
