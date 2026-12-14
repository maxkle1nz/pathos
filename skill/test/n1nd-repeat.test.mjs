import {test} from "node:test";
import assert from "node:assert/strict";
import {learnReads} from "../bin/n1nd-repeat.mjs";

const project="lab", file="src/main.js";
const examples=["foo","bar"].map(query=>({project,file,query,verified:true,request:'localize "'+query+'"'}));
const task={project,request:'localize "baz"'};

test("generalizes verified project reads to an unseen literal in PT and EN",()=>{
  assert.deepEqual(learnReads(examples,task),{file,query:"baz"});
  const other={...examples[0],project:"other",file:"other.js"};
  assert.deepEqual(learnReads([...examples,other],{project,request:'Find "A.*B"'}),{file,query:"A.*B"});
});

test("requires independent consistent evidence",()=>{
  const [a,b]=examples;
  for (const rows of [[],[a],[a,a],[a,{...b,verified:false}],[a,{...b,project:"other"}],
    [a,b,{...a,file:"other.js"}],[a,b,{...a,query:"bad"}]]) {
    assert.equal(learnReads(rows,task),null);
  }
  assert.equal(learnReads(examples,{request:task.request}),null);
});

test("rejects unsafe paths, edits and compound tasks",()=>{
  for (const path of ["../x","a/../x","C:/x","/x","a\\b",".env","a//b","aux.js","x:stream","a."]) {
    assert.equal(learnReads(examples.map(row=>({...row,file:path})),task),null);
  }
  for (const request of ['find ""','find "a" and edit','run "a"','find "x" in y','find "a" "b"']) {
    assert.equal(learnReads(examples,{project,request}),null);
  }
});
