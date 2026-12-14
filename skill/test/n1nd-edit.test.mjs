import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { editSession, selectEdit, expansionLimit, expansionEconomics, meterExpansion } from "../bin/n1nd.mjs";

const cli = fileURLToPath(new URL("../../bin/pathos.mjs", import.meta.url));
const job = { request: "Extract the identity transformation", source: "a.py",
  files: { "a.py": "def identity(x):\n    return x\ndef other():\n    return 0\n", "b.py": "" } };
function edit(data, status = 0) {
  const res = spawnSync(process.execPath, [cli, "n1nd", "edit"], {
    env: { ...process.env, PATHOS_N1ND_ENCODER: "", PATHOS_HEADLIGHT_SWEEP: "0" },
    encoding: "utf8", windowsHide: true, input: JSON.stringify(data)
  });
  assert.equal(res.status, status, res.stderr + res.stdout);
  return JSON.parse(res.stdout);
}

test("isolated session learns only accepted immutable previews and reuses history during selection", async () => {
  const seen = [];
  const run = data => {
    if (data.lessons) seen.push(data.lessons);
    return edit(data);
  };
  const session = editSession(run);
  const { plan, decision } = await session.plan(job);
  assert.equal(decision, null);
  const edits = [["a.py", 2, 2, "    return x + 1"]];
  const accept = verify => session.accept(job, plan.snapshot, edits, verify);
  for (const check of [() => false, () => "true", files => { files["a.py"] = ""; return true; }])
    await assert.rejects(accept(check), /verification failed/);
  await session.plan(job);
  assert.deepEqual(seen.at(-1), []);
  const verify = async files => files["a.py"].includes("return x + 1");
  const { preview, learned } = await accept(verify);
  assert.equal(learned, true);
  await accept(verify);
  const next = { ...job, files: preview.files };
  await session.plan(next, options(0.82));
  assert.equal(seen.at(-1).length, 1);
  assert.equal(seen.at(-1)[0].name, "identity");
  assert.deepEqual(seen.at(-2), seen.at(-1));
  await editSession(run).plan(next);
  assert.deepEqual(seen.at(-1), []);
});

test("resolve skips Jev only for an exact session replay with fresh immutable verification", async () => {
  const session = editSession(edit);
  const { plan } = await session.plan(job);
  const edits = [["a.py", 2, 2, "    return x + 1"]];
  const { preview } = await session.accept(job, plan.snapshot, edits, files => files["a.py"].includes("x + 1"));
  let calls = 0, checks = 0;
  const selector = { allowPaid: true, key: "mock", send: async () => { calls++; throw Error("offline"); } };
  const replay = await session.resolve(structuredClone(job), async files => {
    checks++;
    return files["a.py"] === preview.files["a.py"];
  }, selector);
  assert.deepEqual(replay, { preview, plan: null, decision: null });
  assert.equal(checks, 1);
  assert.equal(calls, 0);
  for (const [instance, input, verify] of [
    [session, { ...job, request: job.request + " twice" }, () => true],
    [session, { ...job, files: { ...job.files, "b.py": "# modified\n" } }, () => true],
    [editSession(edit), job, () => true],
    [session, job, () => { checks++; return false; }],
    [session, job, files => { checks++; files["a.py"] = ""; return true; }]
  ]) {
    const before = calls;
    const result = await instance.resolve(input, verify, selector);
    assert.equal(result.preview, null);
    assert.equal(result.plan.request, input.request);
    assert.equal(result.decision.reason, "unavailable");
    assert.equal(calls, before + 1);
  }
  assert.equal(checks, 3);
});

test("resolve relocates only an unchanged unique function and preserves surrounding changes", async () => {
  const session = editSession(edit);
  const original = { ...job, files: { ...job.files, "a.py": "@trace\n" + job.files["a.py"] } };
  const { plan } = await session.plan(original);
  await session.accept(original, plan.snapshot, [["a.py", 3, 3, "    return x + 1"]], () => true);
  const shifted = "def added():\n    return 2\n" + original.files["a.py"].replace("return 0", "return 7");
  const withSource = text => ({ ...original, files: { ...original.files, "a.py": text } });
  let checks = 0;
  const result = await session.resolve(withSource(shifted), files => {
    checks++;
    return files["a.py"] === shifted.replace("return x", "return x + 1");
  });
  assert.equal(result.plan, null);
  assert.ok(result.preview);
  const rejected = await session.resolve(withSource(shifted), () => false);
  assert.equal(rejected.preview, null);
  for (const source of [shifted.replace("@trace", "@different"), shifted.replace("return x", "return x * 2"),
    shifted + "def identity(x):\n    return -x\n"]) {
    const miss = await session.resolve(withSource(source), () => { checks++; return true; });
    assert.equal(miss.preview, null);
    assert.ok(miss.plan);
  }
  assert.equal(checks, 1);
});

test("resolve shifts source edits and cross-file references independently and rejects conflicts", async () => {
  const s = editSession(edit);
  const { plan } = await s.plan(job);
  const edits = [["a.py", 3, 4, "def renamed():\n    return 0"], ["b.py", 1, 0, "@L1-2@"]];
  const identity = "def identity(x):\n    return x\n";
  await s.accept(job, plan.snapshot, edits, files => files["b.py"] === identity);
  const source = "# prefix\n" + identity + "def independent():\n    return 7\n" + "def other():\n    return 0\n";
  const next = (a, b = "") => ({ ...job, files: { "a.py": a, "b.py": b } });
  const hit = await s.resolve(next(source), files =>
    files["b.py"] === identity && files["a.py"] === source.replace("other()", "renamed()"));
  assert.ok(hit.preview);
  for (const changed of [
    next(source.replace("return x", "return x + 1")), next(source.replace("return 0", "return 1")),
    next(source + identity), next(source, "# existing\n"), next(source + "def renamed():\n    pass\n")
  ]) {
    const miss = await s.resolve(changed, () => assert.fail("unsafe transfer"));
    assert.equal(miss.preview, null);
    assert.ok(miss.plan);
  }
});

test("shared edit memory limits per project, isolates revisions and rolls back failed eviction", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    const revision = createHash("sha256").update(job.files[job.source]).digest("hex");
    const run = data => data.lessons ? data.lessons : data.acceptedSnapshot
      ? { lesson: { source: job.source, revision, name: "identity", request: data.job.request } }
      : { snapshot: "s", resultSnapshot: "r", files: job.files };
    const open = project => editSession(run, { db, project });
    assert.throws(() => open("  "));
    const a = open("team's A"), b = open("team B");
    const save = (session, request) => session.accept({ ...job, request }, "s", [], () => true);
    await save(b, "independent");
    for (let i = 0; i < 128; ++i) await save(a, String(i));
    await save(a, "0");
    db.exec("CREATE TRIGGER deny_eviction BEFORE DELETE ON n1nd_edit_lessons BEGIN SELECT RAISE(ABORT, 'denied'); END");
    await assert.rejects(save(a, "128"), /denied/);
    const read = async (session, input = job) => (await session.plan(input)).plan.map(row => row.request);
    assert.equal((await read(a)).length, 128);
    assert.ok(!(await read(a)).includes("128"));
    db.exec("DROP TRIGGER deny_eviction");
    await save(a, "128");
    const data = await read(open("team's A"));
    assert.equal(data.length, 128);
    assert.deepEqual(data.slice(-2), ["0", "128"]);
    assert.ok(!data.includes("1"));
    assert.deepEqual(await read(b), ["independent"]);
    assert.deepEqual(await read(a, { ...job, files: { "a.py": "# changed" } }), []);
    assert.deepEqual(await read(a, { ...job, source: "c.py", files: { "c.py": job.files["a.py"] } }), []);
  } finally {
    db.close();
  }
});

test("economic expansion requires a measured advantage and explicit billing", async () => {
  const row = { id:"paired", tasks:30, localVerified:30, jevVerified:30,
    localUsd:0.30, jevUsd:0.20, identicalDeltaUsd:0.04, localSeconds:1, jevSeconds:3 };
  const data = { ...edit({ job }), expandable:["other"], selected:["identity"] };
  const opts = (history, usdPerSecond) => ({ mode:"expand", economics:{ history, usdPerSecond } });
  for (const history of [[], [row, { ...row, id:" paired " }], [{ ...row, jevVerified:29 }],
    [{ ...row, tasks:29, localVerified:29, jevVerified:29 }], [{ ...row, localUsd:Infinity }],
    [{ ...row, identicalDeltaUsd:-1 }]]) {
    assert.equal((await selectEdit(data, opts(history, 0))).reason, "economics-incomplete");
  }
  assert.equal(expansionEconomics([row], -1), null);
  assert.equal(expansionEconomics([row], 0.03).netUsd, 0);
  assert.equal(expansionEconomics([row], 0.02).worthIt, true);
  let sent = 0;
  for (const price of [0.03, 0.04]) {
    const blocked = await selectEdit(data, { ...opts([row], price), allowPaid:true, key:"mock",
      send: async () => { sent++; throw new Error("unexpected"); } });
    assert.equal(blocked.reason, "economics-local");
  }
  assert.equal(sent, 0);
  await assert.rejects(selectEdit(data, opts([row], 0.02)), /approved billing/);
  const approved = await selectEdit(data, { ...opts([row], 0.02), ...options(0.9) });
  assert.equal(approved.receipt.usage.input_tokens, 42);
});

test("Paired receipts include retries, neutralize identical prompts and block incomplete evidence", async () => {
  const ids = Array.from({ length: 30 }, (_, i) => "t" + i);
  const model = "same";
  function arm(paid) {
    const calls = [ids.slice(0, 15), ids.slice(15)].map((batch, i) => ({
      session: String(paid) + i, model, ids: batch, phase: "first", prep: 1, promptSha: "a".repeat(64),
      delivery: { calls: 1, fresh: paid ? 10 : 20, cached: 0, write: 0, output: 1, total: paid ? 11 : 21 }
    }));
    if (paid) calls.reverse();
    else calls.push({ ...calls[0], session: "retry", ids: ["t1"], phase: "repair" });
    return { calls, verified: ids, seconds: { rank: 1, jev: +paid, build: 1, validation: 1 },
      decisions: paid ? ids.map((id, i) => i ? { id, skipped: true } : { id, inputTokens: 1 }) : [] };
  }
  const cohort = { id: "c", model, rates: { fresh: 1, cached: 0, write: 0, output: 1, jev: 1 },
    local: arm(false), jev: arm(true) };
  const history = meterExpansion([cohort]);
  assert.equal(history[0].localSeconds, 6);
  assert.equal(history[0].jevSeconds, 6);
  assert.ok(Math.abs(expansionEconomics(history, 0).savedUsd - 20e-6) < 1e-12);
  const run = economics => selectEdit({ candidates: [{ name: "a" }, { name: "b" }], selected: ["a"], request: "x" },
    { mode: "expand", economics: { usdPerSecond: 0, ...economics } });
  await assert.rejects(run({ cohorts: [cohort] }), /approved billing/);
  assert.equal((await run({ cohorts: [cohort], history })).reason, "economics-incomplete");
  for (const mutate of [
    c => c.jev.decisions.pop(), c => c.jev.calls[0].session = c.local.calls[0].session,
    c => c.local.calls[0].model = "other", c => c.local.verified.pop(),
    c => c.local.calls[0].delivery.total++, c => c.jev.decisions[0].inputTokens = 0,
    c => c.local.calls.pop() && c.local.calls.pop()
  ]) {
    const copy = structuredClone(cohort);
    mutate(copy);
    assert.equal((await run({ cohorts: [copy] })).reason, "economics-incomplete");
  }
  const duplicate = structuredClone(cohort);
  duplicate.id = "different";
  for (const arm of [duplicate.local, duplicate.jev]) for (const call of arm.calls) call.session += "-2";
  assert.equal(meterExpansion([cohort, duplicate]), null);
});

function options(confidence) {
  return { allowPaid: true, key: "mock", send: async (_, { body }) => {
    const query = JSON.parse(body);
    assert.deepEqual(Object.keys(JSON.parse(query.state)[0]).sort(), ["name", "text"]);
    assert.ok(query.questions.pick0.instructions.includes(job.request));
    return { ok: true, json: async () => ({ answers: {
      pick0: { choice: "f0", confidence, probabilities: { f0: 0.93 } }, exists0: { noul: 0.9 }
    }, usage: { input_tokens: 42 } }) };
  } };
}

test("edit stdin to trusted selector and offline reference preview", async () => {
  const plan = edit({ job });
  const { selection, receipt } = await selectEdit(plan, options(0.82));
  assert.equal(selection.name, "identity");
  assert.equal(receipt.usage.input_tokens, 42);
  assert.deepEqual(edit({ job, selection }).selected, ["identity"]);
  const edits = [["b.py", 1, 0, "@L1-2@"]];
  const output = edit({ job, edits, snapshot: plan.snapshot });
  assert.equal(output.files["b.py"], "def identity(x):\n    return x\n");
  assert.ok(edit({ job, edits, snapshot: "stale" }, 2).error);
});

test("billing opt-in, malformed and uncertain hints", async () => {
  const plan = edit({ job });
  await assert.rejects(selectEdit(plan), /approved billing/);
  for (const confidence of [null, 1.01, 0.64, "0.8"]) {
    assert.equal((await selectEdit(plan, options(confidence))).selection, null);
  }
  assert.equal((await selectEdit({ ...plan, candidates: [] })).selection, null);
});


test("expand skips covered plans before billing, including legacy plans", async () => {
  const plan = edit({ job });
  const legacy = { ...plan };
  delete legacy.expandable;
  const visible = { ...plan, selected: ["other"], expandable: [] };
  const covered = { selection: null, reason: "covered" };
  let calls = 0;
  const never = async () => { calls++; assert.fail("unexpected Jev request"); };
  for (const current of [legacy, visible]) {
    assert.deepEqual(await selectEdit(current, { mode: "expand", send: never }), covered);
    assert.deepEqual(await selectEdit(current, {
      mode: "expand", allowPaid: true, key: "mock", send: never
    }), covered);
  }
  assert.equal(calls, 0);
  const eligible = { ...legacy, selected: ["other"] };
  await assert.rejects(selectEdit(eligible, { mode: "expand", send: never }), /approved billing/);
  const response = await selectEdit(eligible, { ...options(0.85), mode: "expand" });
  assert.equal(response.selection.name, "identity");
  assert.equal(response.receipt.usage.input_tokens, 42);
});

test("expand keeps local choices and treats a hint only as additional context", async () => {
  const plan = edit({ job });
  const opts = options(0.85);
  assert.equal((await selectEdit(plan, { ...opts, mode: "expand" })).selection, null);
  const send = async (...args) => {
    const data = await (await opts.send(...args)).json();
    data.answers.exists0.noul = 0.21;
    return { ok: true, json: async () => data };
  };
  const extra = { ...plan, selected: ["other"], expandable: ["identity"] };
  assert.equal((await selectEdit(extra, { ...opts, send })).selection, null);
  assert.deepEqual((await selectEdit(extra, { ...opts, send, mode: "expand" })).selection,
    { snapshot: plan.snapshot, name: "identity", mode: "expand" });
  assert.equal((await selectEdit(extra, { ...options(0.69), mode: "expand" })).selection, null);
  await assert.rejects(selectEdit(plan, { ...opts, mode: "bogus" }), /Unknown selection/);
  for (const fail of [async () => ({ ok: false }), async () => { throw Error("offline"); }]) {
    assert.deepEqual(await selectEdit(plan, { ...opts, send: fail }), { selection: null, reason: "unavailable" });
  }
});


test("expand learns only from complete history and retains ties and lexical plans", async () => {
  const source = job.files["a.py"] + "def third():\n    return 1\ndef fourth():\n    return 2\n";
  const plan = edit({ job: { ...job, files: { "a.py": source } } });
  assert.deepEqual(plan.expandable, ["fourth"]);
  assert.equal(plan.semanticGap, null);
  const history = Array.from({length:25}, (_, i) => ({ gap:i/100, changed:i < 3 }));
  assert.equal(expansionLimit(history), 0.02);
  assert.equal(expansionLimit(history.slice(1)), null);
  assert.equal(expansionLimit([...history, { gap:null, changed:true }]), null);
  const opts = { mode:"expand", expansionHistory:history };
  assert.deepEqual(await selectEdit({ ...plan, semanticGap:0.03 }, opts),
    { selection:null, reason:"local-margin" });
  for (const gap of [null, 0, 0.02, NaN, 3])
    await assert.rejects(selectEdit({ ...plan, semanticGap:gap }, opts), /approved billing/);
  await assert.rejects(selectEdit({ ...plan, semanticGap:0.03 }, {mode:"expand"}), /approved billing/);
});

test("verified targets produce local lessons and require an encoder for reuse", () => {
  const item = edit({ job, verifiedTarget: "identity" });
  assert.equal(item.name, "identity");
  assert.match(item.revision, /^[0-9a-f]{64}$/);
  assert.deepEqual(edit({ job, lessons: [item] }), edit({ job }));
  assert.ok(edit({ job, verifiedTarget: "unknown" }, 2).error);
});

test("capture derives a lesson only from an attested single-function change", () => {
  const snapshot = edit({ job }).snapshot;
  function capture(edits) {
    const data = { job, snapshot, edits };
    const { resultSnapshot, files } = edit(data);
    assert.ok(edit({ ...data, acceptedSnapshot: snapshot }, 2).error);
    const { lesson } = edit({ ...data, acceptedSnapshot: resultSnapshot });
    if (lesson) assert.deepEqual(lesson, edit({ job: { ...job, files }, verifiedTarget: "identity" }));
    return lesson;
  }
  const change = ["a.py", 2, 2, "    return x + 1"];
  assert.equal(capture([change]).name, "identity");
  assert.equal(capture([change, ["a.py", 4, 4, "    return 2"]]), null);
  assert.equal(capture([["a.py", 1, 1, "def renamed(x):"]]), null);
  assert.equal(capture([["b.py", 1, 0, "@L1-2@"]]), null);
  assert.equal(capture([["a.py", 2, 2, "    return x  # only a comment"]]), null);
});

test("repair batches only include excerpts, fail closed on stale snapshots or duplicate ids", () => {
  const previous = edit({ job });
  const repairs = Array.from({length:7}, (_,i) => ({id:String(i),job,previous,
    edits:[["a.py",2,2,"    return 42"]],diagnostic:"incorrect result"}));
  const {batches} = edit({ repairs });
  assert.deepEqual(batches.map(b=>b.length),[6,1]);
  assert.match(batches[0][0].excerpt,/2\|    return x/);
  assert.ok(!batches[0][0].excerpt.includes("4|"));
  assert.ok(!("job" in batches[0][0]));
  assert.ok(edit({repairs:[repairs[0],repairs[0]]},2).error);
  previous.snapshot="stale";
  assert.ok(edit({repairs},2).error);
});
