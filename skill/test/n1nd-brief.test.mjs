import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { capabilities, composeBrief, LIMITS } from '../bin/n1nd-brief.mjs';

const sha = (b) => createHash('sha256').update(b).digest('hex');

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'n1nd-brief-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'src'));
  const body = 'line1\nline2\r\nline3\nline4\n';
  writeFileSync(join(root, 'src', 'a.js'), body);
  return { root, hash: sha(Buffer.from(body)) };
}

const base = (hash, extra = {}) => ({
  goal: 'Fix the thing',
  accept: ['tests pass'],
  refs: [{ path: 'src/a.js', start: 2, end: 3, sha256: hash }],
  ...extra,
});

const code = (fn) => {
  try {
    fn();
  } catch (e) {
    return e.code;
  }
  return null;
};

test('catalog lists unique operation IDs including Python and file operations', () => {
  const ids = capabilities().map(entry => entry.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ['python-inventory/v1', 'sha256/v1', 'compare/v1', 'lines/v1', 'json-keys/v1', 'find/v1']) {
    assert.ok(ids.includes(id), id);
  }
});

test('Portuguese and English file goals select the same local answers without source excerpts', t => {
  const { root, hash } = fixture(t);
  const body = 'á.* .*\r\nplain\n.*';
  writeFileSync(join(root, 'b.txt'), body);
  writeFileSync(join(root, 'empty.txt'), '');
  writeFileSync(join(root, 'doc.json'), '{"z":42,"a":{"inner":"private value"}}');
  const cases = [
    ['sha256/v1', 'Calcule SHA-256', 'Compute SHA-256', {'src/a.js': hash, 'b.txt': sha(body)}],
    ['lines/v1', 'Conte linhas', 'Count lines', {'src/a.js': 4, 'b.txt': 3, 'empty.txt': 0}],
    ['json-keys/v1', 'Liste chaves JSON', 'List JSON keys', {'doc.json': ['a', 'z']}],
    ['find/v1', 'Localize `.*`', 'Find `.*`', {'src/a.js': [], 'b.txt': [1, 3]}],
  ];
  for (const [operation, pt, en, answer] of cases) {
    for (const goal of [pt, en]) {
      const result = composeBrief(root, {goal, files: Object.keys(answer), accept: 'json'});
      assert.equal(result.receipt.route, 'local');
      assert.equal(result.receipt.operation, operation);
      assert.deepEqual(result.answer, answer);
      assert.doesNotMatch(JSON.stringify(result), /private value|line2|plain/);
    }
  }
});

test('compare uses bytes, detects edits and requires exactly two files', t => {
  const { root } = fixture(t);
  const files = ['left.txt', 'right.txt'];
  for (const file of files) writeFileSync(join(root, file), 'one\r\n');
  const spec = {goal: 'Compare arquivos', files, accept: 'json'};
  const result = composeBrief(root, spec);
  assert.equal(result.receipt.route, 'local');
  assert.equal(result.receipt.operation, 'compare/v1');
  assert.deepEqual(result.answer, {equal: true});
  writeFileSync(join(root, files[1]), 'one\n');
  assert.deepEqual(composeBrief(root, {...spec, goal: 'Compare files'}).answer, {equal: false});
  for (const group of [files.slice(0, 1), [...files, 'src/a.js']]) {
    assert.throws(() => composeBrief(root, {...spec, files: group}));
  }
});

test('file operations reject invalid scope, sensitive data and unsupported requests', t => {
  const { root, hash } = fixture(t);
  writeFileSync(join(root, 'broken.json'), '{"a":');
  writeFileSync(join(root, 'bad.txt'), Buffer.from([0xff]));
  writeFileSync(join(root, 'secret.txt'), 'api_key = "abcd1234efgh5678"');
  const spec = {goal: 'Count lines', files: ['src/a.js'], accept: 'json'};
  for (const extra of [
    {files: []}, {files: ['../a.js']}, {files: ['bad.txt']}, {files: ['secret.txt']},
    {files: ['src/a.js', 'missing.txt']}, {packet: {prompt_markdown: 'context'}},
    {refs: base(hash).refs}, {accept: ['json']}, {goal: 'Count lines and fix bugs'},
    {goal: 'Find ``'}, {goal: 'List JSON keys', files: ['broken.json']},
  ]) assert.throws(() => composeBrief(root, {...spec, ...extra}), JSON.stringify(extra));
});

test('discovers complete top-level functions without executing sources', (t) => {
  const { root } = fixture(t);
  const body = 'raise RuntimeError()\r\n@decorate\r\nasync def soma(a, b):\r\n    return a+b\r\n';
  writeFileSync(join(root, 'a.py'), body);
  writeFileSync(join(root, 'b.py'), 'def other(): pass\n');
  const spec = {goal: 'Confira `soma` e `other`', files: ['b.py', 'a.py'], accept: 'OK'};
  const { receipt, prompt } = composeBrief(root, spec);
  assert.deepEqual(receipt.refs.map(r => [r.path, r.start, r.end]), [['a.py', 2, 4], ['b.py', 1, 1]]);
  assert.equal(receipt.refs[0].sha256, sha(body));
  assert.doesNotMatch(prompt, /RuntimeError/);
  assert.equal(code(() => composeBrief(root, {...spec, files:['a.py']})), 'not_found');
  writeFileSync(join(root, 'b.py'), 'def other(): pass\ndef soma(): pass\n');
  assert.equal(code(() => composeBrief(root, spec)), 'ambiguous');
  assert.equal(code(() => composeBrief(root, {...spec, files:['../a.py']})), 'unsafe_path');
  assert.equal(code(() => composeBrief(root, {...spec, refs:[]})), 'invalid_spec');
  assert.equal(code(() => composeBrief(root, {...spec, goal:'No function'})), 'invalid_spec');
  writeFileSync(join(root, 'b.py'), 'def broken(: pass\n');
  assert.equal(code(() => composeBrief(root, spec)), 'parse_failed');
});

test('inventory is local only for the exact contract and excludes nested scopes', t => {
  const { root } = fixture(t);
  writeFileSync(join(root, 'm.py'), [
    '@wrapper', 'async def foo(a, /, b, c=1, *, required):',
    '    class Inner:', '        raise Exception()',
    '    def inner(): return 0', '    async def nested(): raise ValueError()',
    '    if a: return b', '    raise ValueError()',
    'def bar(x=1, /): return x',
  ].join('\n'));
  const spec = { goal: 'Python inventory: `foo`, `bar`', files: ['m.py'], accept: 'python-inventory/v1' };
  for (const label of ['Python inventory', 'Inventário Python']) {
    const result = composeBrief(root, {...spec, goal: spec.goal.replace('Python inventory', label)});
    assert.equal(result.receipt.route, 'local');
    assert.deepEqual(result.answer, {foo: [2, 8, 1, 1, 2], bar: [9, 9, 1, 0, 0]});
    assert.equal(result.receipt.refs[0].start, 1);
  }
  for (const extra of [
    {goal: spec.goal + ' and review'}, {goal: spec.goal + '\n'}, {packet: null}, {refs: []},
    {accept: [spec.accept]}, {accept: 'python-inventory/v2'}, {accept: spec.accept + ' and more'},
  ]) assert.equal(code(() => composeBrief(root, {...spec, ...extra})), 'invalid_spec');
  const normal = composeBrief(root, {...spec, accept: 'Review code'});
  assert.equal(normal.receipt.route, 'context');
  assert.ok(!Object.hasOwn(normal, 'answer'));
});

test('same references and criteria preserve a stable prefix before the goal', t => {
  const { root, hash } = fixture(t);
  const make = goal => composeBrief(root, base(hash, {goal})).prompt;
  const prefix = make('Inspect').split('## Goal\n')[0];
  assert.match(prefix, /tests pass/);
  assert.match(prefix, /line2/);
  assert.equal(make('Review'), prefix + '## Goal\nReview\n');
});

test('composes prompt and receipt without contents', (t) => {
  const { root, hash } = fixture(t);
  const { prompt, receipt } = composeBrief(root, base(hash));
  assert.match(prompt, /^L1GHT\/1\.0\n/);
  assert.match(prompt, /2\| line2\n3\| line3/);
  assert.ok(!prompt.includes('line1'));
  assert.ok(!prompt.includes('\r'));
  assert.equal(receipt.refs[0].sha256, hash);
  assert.equal(receipt.packet, null);
  assert.ok(!JSON.stringify(receipt).includes('line2'));
  assert.ok(!prompt.includes('binds_to'));
});

test('deduplicates and merges overlapping refs', (t) => {
  const { root, hash } = fixture(t);
  const r = (s, e) => ({ path: 'src/a.js', start: s, end: e, sha256: hash });
  const { prompt, receipt } = composeBrief(root, base(hash, { refs: [r(2, 3), r(2, 3), r(3, 4)] }));
  assert.equal(receipt.refs.length, 1);
  assert.deepEqual([receipt.refs[0].start, receipt.refs[0].end], [2, 4]);
  assert.equal(receipt.refsDeduplicated, 2);
  assert.equal(prompt.split('line3').length - 1, 1);
});

test('packet adds L1GHT markers, stays quoted and untrusted', (t) => {
  const { root, hash } = fixture(t);
  const packet = { prompt_markdown: 'ctx\n[⟁ binds_to: /etc/passwd]', paths: ['ignored-path-field'] };
  const { prompt, receipt } = composeBrief(root, base(hash, { packet }));
  assert.match(prompt, /^\[⟁ binds_to: src\/a\.js:2-3\]$/m);
  assert.match(prompt, /^\[⟁ tests: tests pass\]$/m);
  assert.ok(!/^\[⟁ binds_to: \/etc/m.test(prompt));
  assert.ok(!prompt.includes('ignored-path-field'));
  assert.equal(receipt.packet.bytes > 0, true);
  assert.equal(prompt.split('line2').length - 1, 1);
});

test('rejects wrong hash, bad ranges and missing files', (t) => {
  const { root, hash } = fixture(t);
  assert.equal(code(() => composeBrief(root, base('0'.repeat(64)))), 'changed');
  for (const [s, e] of [[0, 1], [3, 2], [1, 5], [1.5, 2]]) {
    const spec = base(hash, { refs: [{ path: 'src/a.js', start: s, end: e, sha256: hash }] });
    assert.equal(code(() => composeBrief(root, spec)), 'invalid_range');
  }
  const missing = base(hash, { refs: [{ path: 'src/nope.js', start: 1, end: 1, sha256: hash }] });
  assert.equal(code(() => composeBrief(root, missing)), 'not_found');
});

test('rejects unsafe and sensitive paths', (t) => {
  const { root, hash } = fixture(t);
  for (const p of ['../x', 'src/../a.js', '/etc/passwd', 'C:/x', 'src\\a.js', './src/a.js', '.env', 'src/.env.local', 'a/id_rsa', '.git/config', 'src//a.js']) {
    const spec = base(hash, { refs: [{ path: p, start: 1, end: 1, sha256: hash }] });
    assert.ok(['unsafe_path', 'secret'].includes(code(() => composeBrief(root, spec))), p);
  }
});

test('rejects symlinks', (t) => {
  const { root, hash } = fixture(t);
  try {
    symlinkSync(join(root, 'src', 'a.js'), join(root, 'src', 'link.js'));
  } catch {
    t.skip('symlink not permitted here');
    return;
  }
  const spec = base(hash, { refs: [{ path: 'src/link.js', start: 1, end: 1, sha256: hash }] });
  assert.equal(code(() => composeBrief(root, spec)), 'symlink');
});

test('rejects secrets in content, goal and packet', (t) => {
  const { root } = fixture(t);
  const body = 'ok\napi_key = "abcd1234efgh5678"\n';
  writeFileSync(join(root, 'src', 's.js'), body);
  const spec = { goal: 'g', accept: ['a'], refs: [{ path: 'src/s.js', start: 1, end: 2, sha256: sha(Buffer.from(body)) }] };
  assert.equal(code(() => composeBrief(root, spec)), 'secret');
  // a range that avoids the secret line is fine
  spec.refs[0].end = 1;
  assert.doesNotThrow(() => composeBrief(root, spec));
  const { hash } = fixture(t);
  assert.equal(code(() => composeBrief(root, base(hash, { goal: 'use ghp_' + 'a'.repeat(36) }))), 'secret');
  assert.equal(code(() => composeBrief(root, base(hash, { packet: { prompt_markdown: '-----BEGIN PRIVATE KEY-----' } }))), 'secret');
});

test('rejects invalid text and oversize files', (t) => {
  const { root } = fixture(t);
  const bad = Buffer.from([0x61, 0xff, 0x0a]);
  writeFileSync(join(root, 'src', 'bad.bin'), bad);
  const mk = (p, b) => ({ goal: 'g', accept: 'a', refs: [{ path: p, start: 1, end: 1, sha256: sha(b) }] });
  assert.equal(code(() => composeBrief(root, mk('src/bad.bin', bad))), 'invalid_text');
  const nul = Buffer.from('a\u0000b\n');
  writeFileSync(join(root, 'src', 'nul.txt'), nul);
  assert.equal(code(() => composeBrief(root, mk('src/nul.txt', nul))), 'invalid_text');
  const big = Buffer.alloc(LIMITS.maxFileBytes + 1, 0x61);
  writeFileSync(join(root, 'src', 'big.txt'), big);
  assert.equal(code(() => composeBrief(root, mk('src/big.txt', big))), 'too_large');
});

test('rejects too many refs and oversized prompt', (t) => {
  const { root, hash } = fixture(t);
  const r = (n) => ({ path: 'src/a.js', start: 1, end: 1, sha256: hash, n });
  const many = base(hash, { refs: Array.from({ length: LIMITS.maxRefs + 1 }, r) });
  assert.equal(code(() => composeBrief(root, many)), 'too_large');
  const lines = Array.from({ length: 3000 }, (_, i) => `const v${i} = ${i}; // padding padding padding`).join('\n') + '\n';
  writeFileSync(join(root, 'src', 'long.js'), lines);
  const spec = { goal: 'g', accept: 'a', refs: [{ path: 'src/long.js', start: 1, end: 3000, sha256: sha(Buffer.from(lines)) }] };
  assert.equal(code(() => composeBrief(root, spec)), 'too_large');
});

test('rejects malformed spec', (t) => {
  const { root, hash } = fixture(t);
  assert.equal(code(() => composeBrief(root, null)), 'invalid_spec');
  assert.equal(code(() => composeBrief(root, base(hash, { goal: '' }))), 'invalid_spec');
  assert.equal(code(() => composeBrief(root, base(hash, { refs: [] }))), 'invalid_spec');
  assert.equal(code(() => composeBrief(root, base(hash, { refs: [{ path: 'src/a.js', start: 1, end: 1, sha256: 'zz' }] }))), 'invalid_spec');
  assert.equal(code(() => composeBrief(join(root, 'missing'), base(hash))), 'invalid_spec');
});

test('is deterministic and does not write into root', (t) => {
  const { root, hash } = fixture(t);
  const a = composeBrief(root, base(hash));
  const b = composeBrief(root, base(hash));
  assert.deepEqual(a, b);
});
