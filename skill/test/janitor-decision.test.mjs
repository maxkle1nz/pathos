import test from "node:test";
import assert from "node:assert/strict";
import { decide } from "../bin/janitor-decision.mjs";

const base = { topic: "How long are reports kept?", current: "Check the old manual.",
  candidates: ["Reports are kept for a month.", "Indexes are updated daily."] };
function fake() {
  const calls = { local: 0, cloud: 0, reservations: 0 };
  const options = { infer: true, digest: "first", allowCerebras: true, day: "2026-12-15", hour: "2026-12-15T09",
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

test("hourly cloud budget resumes after the UTC boundary without repeating local inference", async () => {
  const { calls, options } = fake();
  for (let n = 1; n <= 3; n++) {
    const d = await decide({ ...base, current: "Reference " + n }, options);
    assert.equal(d.summary.status, n <= 2 ? "selected" : "budget");
  }
  assert.deepEqual(calls, { local: 3, cloud: 2, reservations: 2 });
  const same = { ...base, current: "Reference 3" };
  assert.equal((await decide(same, { ...options, retry: true })).summary.cached, true);
  options.hour = "2026-12-15T10";
  assert.equal((await decide(same, { ...options, infer: false })).summary.status, "pending");
  const resumed = await decide(same, options);
  assert.equal(resumed.summary.hourCerebras, 1);
  assert.equal(resumed.summary.cerebras, 3);
  assert.equal(resumed.summary.hourlyLimit, 2);
  assert.equal(resumed.summary.dailyLimit, 48);
  assert.deepEqual(calls, { local: 3, cloud: 3, reservations: 3 });
  const again = await decide(base, { ...options, day: "2026-12-16", hour: "2026-12-16T00" });
  assert.equal(again.summary.cerebras, 1);
});

test("48 local attempts per day, local exhaustion never causes a cloud fallback", async () => {
  const { options, calls } = fake();
  options.choose = () => ++calls.local && 1;
  for (let n = 1; n <= 49; n++) {
    const d = await decide({ ...base, current: "Reference " + n }, options);
    assert.equal(d.summary.status, n <= 48 ? "selected" : "budget");
    assert.equal(d.summary.localDailyLimit, 48);
  }
  const same = { ...base, current: "Reference 49" };
  assert.equal((await decide(same, { ...options, hour: "2026-12-15T10" })).summary.cached, true);
  assert.deepEqual(calls, { local: 48, cloud: 0, reservations: 0 });
  assert.equal((await decide(same, { ...options, day: "2026-12-16", hour: "2026-12-16T00" })).summary.local, 1);
});

test("quota consumed by a different checkout is retried on the next hour only", async () => {
  const { options, calls } = fake();
  const windows = [];
  options.reserve = (day, hour) => {
    windows.push([day, hour]);
    return windows.length > 1;
  };
  assert.equal((await decide(base, options)).summary.status, "budget");
  assert.equal((await decide(base, options)).summary.cached, true);
  assert.equal((await decide(base, { ...options, hour: "2026-12-15T10" })).semantic(base), 1);
  assert.deepEqual(windows, [["2026-12-15", "2026-12-15T09"], ["2026-12-15", "2026-12-15T10"]]);
  assert.equal(calls.local, 1);
});

test("unsuccessful remote calls take both hourly slots, excessive payloads take none", async () => {
  const { options, calls } = fake();
  const long = { ...base, candidates: Array.from({ length: 8 }, (_, n) => n + " " + "área ".repeat(27) + "fim") };
  assert.equal((await decide(long, options)).summary.status, "uncertain");
  assert.equal(calls.reservations, 0);
  options.fallback = () => { calls.cloud++; throw Error("timeout"); };
  for (let n = 0; n < 3; n++) {
    const decision = await decide(base, { ...options, retry: true });
    assert.equal(decision.summary.status, n < 2 ? "unavailable" : "budget");
  }
  assert.deepEqual(calls, { local: 2, cloud: 2, reservations: 2 });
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
