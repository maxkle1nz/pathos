import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {preflight} from '../bin/n1nd-gold.mjs';

test('npm inventory lists simple scripts without exposing or executing their bodies',()=>{
  const root=mkdtempSync(join(tmpdir(),'inventory326-'));
  writeFileSync(join(root,'marker.js'),"require('fs').writeFileSync('ran','1')");
  for(const scripts of [{build:'vite build'},{build:'sha256sum marker.js'},{test:'node marker.js'},{test:'node marker.js',build:'node marker.js && vite build'}]){
    const pkg=JSON.stringify({scripts});
    writeFileSync(join(root,'package.json'),pkg);
    const result=preflight(root);
    assert.equal(result.answer.executed,false);
    assert.equal(result.answer.passed,null);
    assert.equal(existsSync(join(root,'ran')),false);
    const rows=result.answer.recipes;
    assert.deepEqual(rows.map(r=>r.name).sort(),Object.keys(scripts).sort());
    for(const row of rows){
      assert.equal(row.eligible,false);
      if(row.name==='build')assert.equal(row.kind,'npm-build');
      assert.equal(row.sha256,createHash('sha256').update(pkg).digest('hex'));
      assert.ok(!JSON.stringify(result).includes(scripts[row.name]));
    }
  }
});
