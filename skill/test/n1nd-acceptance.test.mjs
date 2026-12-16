import assert from "node:assert/strict";
import {test} from "node:test";
import {mkdtempSync,writeFileSync,rmSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {createHash} from "node:crypto";
import {prepareAcceptance} from "../bin/n1nd-brief-file.mjs";

test("exact artifacts only, snapshot and reject unsafe or ambiguous evidence",async t=>{
  const input='{"n":[1,4,-2]}';
  for(const [op,value] of Object.entries({soma:3,min:-2,max:4,amplitude:6,contagem:3,bytes:input.length,sha256:createHash("sha256").update(input).digest("hex")})){
    const root=mkdtempSync(join(tmpdir(),"artifact-"));
    t.after(()=>rmSync(root,{recursive:true,force:true}));
    const save=(f,s)=>writeFileSync(join(root,f),s);
    const check=()=>prepareAcceptance(root,"Leia e execute b.md","r.json");
    const spec="Aceite local: "+op+" data.json"+(["bytes","sha256"].includes(op)?"":" n")+" -> v.txt";
    save("data.json",input);
    for(const s of [spec+"\n"+spec,spec.replace("data","../data"),spec.replace("data","credentials")]){
      save("b.md",s);
      assert.equal(await check(),undefined);
    }
    save("b.md",spec);
    if(op==="soma")for(const invalid of ['{"n":[2],"n":[3]}','{"n":[9007199254740991,1]}','{"n":[3.1]}']){
      save("data.json",invalid);
      assert.equal(await check(),undefined);
    }
    save("data.json",input);
    const verify=await check();
    assert.equal(verify().status,"review");
    save("v.txt",value+"\r\n");
    assert.equal(await check(),undefined);
    const json=JSON.stringify({arquivo:"v.txt",valor:value,pendencias:"nenhuma"});
    for(const bad of [json.replace("nenhuma","sim"),json.replace("{",'{"valor":8,'),json.replace("v.txt","x.txt"),"{"]){
      save("r.json",bad);
      assert.equal(verify().status,"review");
    }
    save("r.json",json);
    assert.equal(verify().status,"accepted");
    assert.match(verify().proof,/^[a-f0-9]{64}$/);
    save("v.txt","1x");
    assert.equal(verify().reason,"value");
    save("data.json",input+" ");
    assert.equal(verify().reason,"changed");
  }
});

test("prepare quality gates before delegation, deny drift, skipped tests and regressions",async t=>{
  const root=mkdtempSync(join(tmpdir(),"gate-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const save=(f,s)=>writeFileSync(join(root,f),s);
  const sha256=createHash("sha256").update("abc").digest("hex");
  const info={revision:"abc1234",env:"local"};
  const build={...info,exitCode:0,file:"app.bin",sha256};
  const tests={...info,exitCode:0,expected:2,passed:2,failed:0,skipped:0,cancelled:0,todo:0};
  const perf={...info,baselineRevision:"abc1233",baselineEnv:"local",metric:"duration",unit:"ms",direction:"lower",before:10,after:8,tolerance:0};
  const prepare=async (op,request,obj)=>{
    save("brief.md","Confira "+op+" em prova.json e grave "+request+" em alvo.txt.");
    save("prova.json",typeof obj==="string"?obj:JSON.stringify(obj));
    save("app.bin","abc");
    return prepareAcceptance(root,"Leia e execute brief.md","rel.json");
  };
  for(const [op,request,obj,value,bad] of [
    ["build","os bytes",build,3,[{...build,exitCode:1},{...build,sha256:"0".repeat(64)}]],
    ["manifesto","a quantidade de arquivos",{"app.bin":sha256},1,[{"app.bin":"x"},{"app.bin":sha256,"APP.bin":sha256},'{"app.bin":"a","app.bin":"b"}']],
    ["testes","o total aprovado",tests,2,["skipped","failed","cancelled","todo","exitCode","expected"].map(k=>({...tests,[k]:1}))],
    ["regressão","a diferença",perf,-2,[{...perf,after:11},{...perf,baselineEnv:"other"},{...perf,direction:"higher"}]]
  ]){
    for(const invalid of bad){
      const gate=await prepare(op,request,invalid);
      assert.notEqual(gate?.ready,true);
      assert.notEqual(gate?.().status,"accepted");
    }
    const check=await prepare(op,request,obj);
    assert.equal(check.ready,true);
    assert.equal(check.operation,op);
    save("alvo.txt",String(value));
    save("rel.json",JSON.stringify({valor:value,arquivo:"alvo.txt",pendencias:"nenhuma"}));
    assert.equal(check().status,"accepted");
    save(["build","manifesto"].includes(op)?"app.bin":"prova.json","tampered");
    assert.equal(check().reason,"changed");
    for(const f of ["alvo.txt","rel.json"])rmSync(join(root,f));
  }
});
