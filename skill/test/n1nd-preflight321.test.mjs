import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { hybrid, preflight } from '../bin/n1nd-gold.mjs';
import { runN1nd } from '../bin/n1nd.mjs';

test('Python preflight reports missing imports and updates the receipt when a sibling appears', () => {
  const root = mkdtempSync(join(tmpdir(), 'preflight-unresolved-'));
  writeFileSync(join(root, 'test_game.py'), 'import missing_arena\nfrom . import json\n');

  const before = hybrid(root, 'Verificar testes offline');
  assert.equal(before.answer.isolationRisk, true);
  assert.equal(before.answer.executed, false);
  assert.match(before.remaining, /Resolve flagged imports/);
  assert.deepEqual(before.answer.recipes[0].siblingImports, []);
  assert.deepEqual(before.answer.recipes[0].unresolvedImports, ['missing_arena', '.json']);

  writeFileSync(join(root, 'missing_arena.py'), 'import missing_rules\nraise RuntimeError()\n');
  const after = preflight(root);
  assert.notEqual(after.receipt.answerSha256, before.receipt.answerSha256);
  assert.deepEqual(after.answer.recipes[0].siblingImports, ['missing_arena.py']);
  assert.deepEqual(after.answer.recipes[0].unresolvedImports, ['.json', 'missing_rules']);
});

test('standard library imports do not flag isolation unless the workspace has a sibling', () => {
  const root = mkdtempSync(join(tmpdir(), 'preflight-stdlib-'));
  writeFileSync(join(root, 'test_game.py'), [
    '"""',
    'import only_in_docstring',
    'runpy.run_path("docstring.py")',
    '"""',
    '# import only_in_comment',
    'import sys, json, importlib.util, runpy, tomllib',
    'from pathlib import Path',
    'from unittest.mock import patch',
  ].join('\n'));

  const before = preflight(root);
  assert.equal(before.answer.isolationRisk, false);
  assert.equal(before.answer.recipes[0].unresolvedImports, undefined);

  writeFileSync(join(root, 'json.py'), 'raise RuntimeError()\n');
  const after = preflight(root);
  assert.equal(after.answer.isolationRisk, true);
  assert.deepEqual(after.answer.recipes[0].siblingImports, ['json.py']);
});

test('spec_from_file_location and run_path inventory local files without loading them', () => {
  const root = mkdtempSync(join(tmpdir(), 'preflight-file-load-'));
  writeFileSync(join(root, 'test_game.py'), [
    'import importlib.util',
    'import runpy',
    'from pathlib import Path',
    'SCRIPT = Path(__file__).with_name("arena-data.py")',
    'spec = importlib.util.spec_from_file_location(',
    '    "rules", Path(__file__).with_name("rules.py"),',
    ')',
    'state = runpy.run_path(str(SCRIPT))',
  ].join('\r\n'));
  const before = preflight(root);
  assert.equal(before.answer.executed, false);
  assert.equal(before.answer.isolationRisk, true);
  assert.deepEqual(before.answer.recipes[0].unresolvedImports, ['rules.py', 'arena-data.py']);

  for (const file of ['rules.py', 'arena-data.py']) {
    writeFileSync(join(root, file), 'raise RuntimeError()\n');
  }
  const after = preflight(root);
  assert.equal(after.answer.isolationRisk, true);
  assert.equal(after.answer.recipes[0].unresolvedImports, undefined);
  assert.deepEqual(after.answer.recipes[0].siblingImports, ['rules.py', 'arena-data.py']);
  assert.deepEqual(Object.keys(after.answer.recipes[0].dependencies), ['rules.py', 'arena-data.py']);
  writeFileSync(join(root, 'arena-data.py'), 'raise ValueError()\n');
  assert.notEqual(preflight(root).receipt.answerSha256, after.receipt.answerSha256);
});

test('recipe find build reports why a composed npm build is ineligible', async () => {
  const root = mkdtempSync(join(tmpdir(), 'preflight-npm-build-'));
  writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts: { build: 'tsc && vite' } }));
  const log = console.log;
  let result;
  try {
    console.log = line => { result = JSON.parse(line); };
    assert.equal(await runN1nd(['recipe', 'find', 'build'], root, {
      PATHOS_N1ND_REPORTS: '0',
      PATHOS_N1ND_METRICS: '0',
    }), 0);
  } finally {
    console.log = log;
  }
  assert.equal(result.executed, false);
  assert.deepEqual(result.skipped, []);
  assert.equal(result.matches.length, 1);
  assert.equal(result.matches[0].source, 'package.json');
  assert.equal(result.matches[0].name, 'build');
  assert.equal(result.matches[0].eligible, false);
  assert.match(result.matches[0].reason, /scripts\.build.*excluded/);
});
