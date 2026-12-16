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
