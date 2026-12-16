import test from "node:test";
import assert from "node:assert/strict";
import {renderDashboard} from "../bin/specialist-dashboard.mjs";

const base={project:"projeto",mission:"job",asOf:"2026-12-16T14:21:00Z",localReads:0,alerts:4,lab:true};
test("isolated static report escapes all untrusted fields, no links or scripts",()=>{
  const v="</title><script>alert('bad')</script>";
  const html=renderDashboard({...base,mission:v,project:v,areas:[{area:v,state:v,proof:v}],nodes:[{id:v,model:v,client:v,account:v,draft:v,state:v,finalState:v}],limits:[{scope:v}]});
  assert.doesNotMatch(html,/<script|<a\s|<button|\bhref=|\bsrc=|url\(/i);
  assert.match(html,/&lt;script&gt;/);
  assert.match(html,/default-src 'none'/);
});
test("partial USD, unknown values, no inferred savings, project caps and operation status",()=>{
  const html=renderDashboard({...base,summary:{knownUsd:0.000001,knownTokens:12,complete:false},nodes:[{tokens:0,costUsd:0,finalState:"LOCAL_READ"}],limits:[{scope:"project",usedCalls:2,calls:5}]});
  for(const text of ["US$ 0,000001","US$ 0,00","USD · parcial","Chamadas · 2 de 5","Leitura local","sem comprovação","Laboratório","Reservados · —"])assert.ok(html.includes(text),text);
  assert.doesNotMatch(html,/undefined|NaN/);
});
test("empty catalog has no false records",()=>{
  const html=renderDashboard(base);
  assert.match(html,/Nenhuma operação/);
  assert.match(html,/Nenhum limite/);
  assert.doesNotMatch(html,/US\$ 0,00/);
});
