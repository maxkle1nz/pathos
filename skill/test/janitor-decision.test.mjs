import test from "node:test";
import assert from "node:assert/strict";
import { decide } from "../bin/janitor-decision.mjs";

const base = { topic: "How long are reports kept?", current: "Check the old manual.",
  candidates: ["Reports are kept for a month.", "Indexes are updated daily."] };
function fake() {
  const calls = { local: 0, cloud: 0, reservations: 0 };
  const options = { infer: true, digest: "first", allowCerebras: true, day: "2026-12-15",
    choose() { calls.local++; return 0; },
    fallback(input) {
      calls.cloud++;
      assert.deepEqual(Object.keys(input).sort(), ["candidates", "topic"]);
      assert.ok(!JSON.stringify(input).includes(base.current));
      return { choice: 1, inputTokens: 193, outputTokens: 7 };
    },
    reserve() { calls.reservations++; return true; },
    save(row) { options.previous = row; },
  };
  return { calls, options };
}

test("no inference for preview, hook, matching sentence or cached input", async () => {
  const { calls, options } = fake();
  const current = { ...base, current: base.candidates[1] };
  assert.equal((await decide(current, options)).summary.status, "matched");
  assert.equal((await decide(base, { ...options, infer: false })).summary.pending, true);
  assert.equal(calls.local, 0);
  const a = await decide(base, options);
  assert.equal(a.semantic(base), 1);
  assert.throws(() => a.semantic(current), /changed/);
  const b = await decide(base, options);
  assert.equal(b.summary.cached, true);
  assert.equal(b.summary.inputTokens, 193);
  assert.equal(b.summary.outputTokens, 7);
  assert.equal(b.semantic(base), 1);
  assert.deepEqual(calls, { local: 1, cloud: 1, reservations: 1 });
  assert.ok(!JSON.stringify(options.previous).includes(base.current));
});

test("local success, refusal without consent, invalid result and runtime failure never send", async () => {
  for (const answer of [1, 0, -1, "2", null, Error()]) {
    const { calls, options } = fake();
    options.allowCerebras = answer !== 0;
    options.choose = () => { if (answer instanceof Error) throw answer; return answer; };
    const d = await decide(base, options);
    assert.equal(d.semantic(base), answer === 1 ? 1 : 0);
    assert.equal(calls.cloud + calls.reservations, 0);
  }
});

test("eighth call allowed, ninth blocked, next UTC day replenishes", async () => {
  const { calls, options } = fake();
  for (let n = 1; n <= 9; n++) {
    const d = await decide({ ...base, current: "Reference " + n }, options);
    assert.equal(d.summary.status, n <= 8 ? "selected" : "budget");
  }
  assert.deepEqual(calls, { local: 8, cloud: 8, reservations: 8 });
  const again = await decide({ ...base, current: "Reference 9" }, { ...options, day: "2026-12-16" });
  assert.equal(again.summary.cerebras, 1);
});

test("shared exhaustion, sensitive data and ambiguous answers never change text", async () => {
  const { calls, options } = fake();
  const full = await decide(base, { ...options, reserve: () => false });
  assert.equal(full.summary.status, "budget");
  const secret = await decide({ ...base, candidates: ["Visit example.com today.", "Public notes."] }, options);
  assert.equal(secret.summary.pending, true);
  assert.equal(calls.cloud, 0);
  const conflict = { ...base, candidates: ["Reports are kept for ten days.", "Reports are kept for twenty days."] };
  assert.equal((await decide(conflict, options)).semantic(conflict), 0);
  assert.equal((await decide(conflict, options)).summary.cached, true);
  assert.equal(calls.cloud, 1);
});

test("failure is charged once, preserved and explicit retry can resolve it", async () => {
  const { calls, options } = fake();
  const failed = await decide(base, { ...options, fallback: () => { throw Error("temporary"); } });
  assert.equal(failed.summary.status, "unavailable");
  assert.equal((await decide(base, options)).summary.cached, true);
  assert.equal(calls.reservations, 1);
  assert.equal((await decide(base, { ...options, retry: true })).semantic(base), 1);
  assert.equal(calls.reservations, 2);
});
