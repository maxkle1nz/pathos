import test from "node:test";
import assert from "node:assert/strict";
import { adaptiveGroup, resolveAdaptive, askJev, groupProjects, learnCutoff, jevQuestions } from "../bin/n1nd.mjs";

const project = { id: "a", trust: "x", functions: [{ name: "f", text: "def f(): pass" }],
  jobs: [{ id: "j", request: "Copy function f into result.py." }] };
const rows = [1, 2, 3].map(id => ({ id, family: "named", score: 1, correct: true, saved: 1, fee: 0, repair: 4 }));
const plan = { projects: [project, { ...project, id: "b" }], trust: "x" };

test("cold prompts share a batch with distinct keys, local results stay out", () => {
  assert.deepEqual(groupProjects(plan).groups[0].map(p => p.jobs[0].id), ["a/j", "b/j"]);
  const result = groupProjects({ ...plan, history: rows });
  assert.equal(result.groups.length, 0);
  assert.equal(result.local[1].text, project.functions[0].text);
});
test("fees, sparse history or errors can disable selection", () => {
  assert.equal(learnCutoff(rows.slice(1), "named"), null);
  assert.equal(learnCutoff(rows.map(r => ({ ...r, fee: 1 })), "named"), null);
  assert.equal(learnCutoff(rows.map(r => ({ ...r, correct: false })), "named"), null);
  assert.throws(() => learnCutoff([...rows, rows[0]], "named"));
});
test("reject mixed trust and duplicate namespaces", () => {
  assert.throws(() => groupProjects({ ...plan, trust: "other" }));
  assert.throws(() => groupProjects({ ...plan, projects: [project, project] }));
});
test("Jev cannot generate code or authorize missing sources", () => {
  const p = { ...project, jobs: [{ id: "k", request: "Copy the function that does nothing into r.py." }] };
  assert.equal(jevQuestions(p).questions.pick0.type, "choice");
  const history = rows.map(r => ({ ...r, family: "jev", score: .8 }));
  const run = choice => groupProjects({ ...plan, history, projects: [{ ...p,
    answers: { pick0: { choice, confidence: .9, probabilities: { [choice]: .9 } }, exists0: { noul: .9 } } }] });
  assert.equal(run("f0").local[0].text, p.functions[0].text);
  assert.equal(run("none").local.length, 0);
  assert.equal(run("f5").local.length, 0);
});
test("Jev uses typed questions and no implicit billing", async () => {
  await assert.rejects(askJev(project));
  const p = { ...project, jobs: [{ id: "a", request: "find a no-op" }] };
  const send = async (url, options) => {
    const q = JSON.parse(options.body).questions;
    assert.equal(q.exists0.type, "noul");
    assert.equal(q.pick0.criteria.f0, "f");
    return { ok: true, json: async () => ({ model: "mock", answers: {}, usage: { input_tokens: 32 } }) };
  };
  const opt = { allowPaid: true, key: "fixture", send };
  assert.equal(await askJev(project, opt), null);
  assert.equal((await askJev(p, opt)).usage.input_tokens, 32);
});

test("absence needs complete inventory, agreement and verified profitable history", () => {
  const p = { ...project, complete: true, jobs: [{ id: "j", request: "Find the sorter" }],
    answers: { pick0: { choice: "none", confidence: .95, probabilities: { none: .95 } }, exists0: { noul: .08 } } };
  const hist = rows.map(r => ({ ...r, family: "absent", score: .8 }));
  const run = (patch, history = hist) => groupProjects({ trust: "x", projects: [{ ...p, ...patch }], history });
  assert.equal(run({}).local[0].text, null);
  for (const patch of [{ complete: false }, { complete: undefined }, { jobs: project.jobs },
    ...[.4, -.1, null, "0"].map(noul => ({ answers: { ...p.answers, exists0: { noul } } }))])
    assert.equal(run(patch).groups.length, 1);
  assert.equal(run({}, hist.slice(1)).groups.length, 1);
  assert.equal(run({}, hist.map(r => ({ ...r, correct: false }))).groups.length, 1);
});
test("UTF-8 budget preserves whole inventories and job keys at split boundaries", () => {
  const p = { ...project, jobs: [{ id: "j", request: "ação" }] };
  const run = (projects, contextBytes) => groupProjects({ trust: "x", projects, contextBytes }).groups;
  const [one] = run([p]);
  const bytes = Buffer.byteLength(JSON.stringify(one));
  assert.throws(() => run([p], bytes - 1), /exceeds/);
  assert.throws(() => run([p], 1), /Invalid/);
  const groups = run([{ ...p, jobs: [...p.jobs, { ...p.jobs[0], id: "k" }] }, { ...p, id: "b" }], bytes);
  assert.deepEqual(groups.map(g => g[0].jobs[0].id), ["a/j", "a/k", "b/j"]);
  for (const g of groups) {
    assert.equal(Buffer.byteLength(JSON.stringify(g)), bytes);
    assert.deepEqual(g[0].functions, p.functions);
  }
});

const gpt = [{ limit: 5, verified: Array.from({ length: 20 }, (_, id) => ({ id: String(id), correct: true })) }];
const semantic = { ...project, jobs: [{ id: "s", request: "Find a no-op" }, ...project.jobs] };
const profile = { view: "full", rows: rows.map(r => ({ ...r, family: "jev", score: .8 })) };
const adaptive = { gptByte: 1, jevByte: .001, gpt, profiles: [profile] };
const input = { trust: "x", projects: [semantic], history: rows, adaptive };

test("compact GPT keeps named results intact and fails closed on weak evidence", async () => {
  const run = opts => resolveAdaptive({ ...input, adaptive: { ...adaptive, jevByte: 10, ...opts } }, assert.fail);
  const r = await run({});
  assert.equal(r.prefix, 5);
  assert.equal(r.groups[0][0].functions[0].text, "def f");
  assert.equal(r.local[0].text, project.functions[0].text);
  assert.equal(r.routes[0].view, "gpt");
  assert.equal((await run({ gpt: [] })).prefix, null);
  assert.equal((await run({ gpt: [{ limit: 5, verified: gpt[0].verified.slice(1) }] })).prefix, null);
  assert.equal((await run({ gpt: [{ limit: 5, verified: [...gpt[0].verified, { id: "x", correct: false }] }] })).prefix, null);
  assert.throws(() => adaptiveGroup({ ...input, mode: "direct" }));
  assert.throws(() => adaptiveGroup({ ...input, trust: "no" }));
});
test("Jev route uses verified returns, fallback handles failure and restores full text", async () => {
  const r = await resolveAdaptive(input, async q => {
    assert.equal(q.id, "a");
    return { answers: { pick0: { choice: "f0", confidence: 1, probabilities: { f0: 1 } }, exists0: { noul: 1 } } };
  });
  assert.equal(r.routes[0].view, "full");
  assert.equal(r.groups.length, 0);
  assert.deepEqual(r.local.map(x => x.text), Array(2).fill(project.functions[0].text));
  const failed = await resolveAdaptive(input, async () => { throw Error("offline"); });
  assert.deepEqual(failed.failures, ["a"]);
  assert.equal(failed.groups[0][0].jobs[0].id, "a/s");
  const pending = profile.rows.map(r => ({ id: "p"+r.id, family: "pending", batch: r.id, correct: false }));
  const profiles = [{ ...profile, rows: [...profile.rows, ...pending] }];
  assert.equal(adaptiveGroup({ ...input, adaptive: { ...adaptive, profiles } }).routes[0].view, "gpt");
});
test("signature route never accepts an absence and omits bodies", async () => {
  const profiles = [{ view: "signature", rows: [...profile.rows, ...profile.rows.map(r => ({ ...r, family: "absent", id: "a"+r.id }))] }];
  const r = await resolveAdaptive({ ...input, adaptive: { ...adaptive, profiles },
    projects: [{ ...semantic, complete: true, functions: [{ name: "f", text: "def f():\n  pass" }] }] }, async q => {
    assert.equal(q.functions[0].text, "def f():");
    return { answers: { pick0: { choice: "none", confidence: 1, probabilities: { none: 1 } }, exists0: { noul: 0 } } };
  });
  assert.deepEqual(r.failures, []);
  assert.equal(r.routes[0].view, "signature");
  assert.equal(r.groups[0][0].jobs[0].id, "a/s");
});
