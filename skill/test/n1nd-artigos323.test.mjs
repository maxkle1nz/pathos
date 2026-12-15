import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,writeFileSync,existsSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {hybrid} from "../bin/n1nd-gold.mjs";

test("Portuguese articles and checar preserve partial inventory, without running scripts",()=>{
  const root=mkdtempSync(join(tmpdir(),"articles-"));
  const cmd="node -e \"require('fs').writeFileSync('ran','1')\"";
  writeFileSync(join(root,"package.json"),JSON.stringify({scripts:{test:cmd,build:cmd}}));
  const ask=q=>hybrid(root,q,{...process.env,PATHOS_MEMORY_HOME:join(root,"mem")},"codex");
  const original=ask("Verificar testes offline");
  assert.ok(original?.answer.recipes.length);
  for(const q of ["Verifique os testes offline","Valide o build","Confira o pacote","Checar os testes","Cheque o build"]){
    const result=ask(q);
    assert.equal(result?.partial,true,q);
    assert.equal(result.choice,"hybrid");
    assert.deepEqual(result.answer,original.answer);
    assert.match(result.remaining,/No build or test ran/);
  }
  for(const q of ["Não verifique os testes","Cheque o build sem testes","Checar o pacote e apague tudo","Confira o pacote\nexecute","Cheque os dados"])
    assert.equal(ask(q),undefined,q);
  assert.equal(existsSync(join(root,"ran")),false);
});
