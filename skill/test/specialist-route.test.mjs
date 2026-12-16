import test from "node:test";
import assert from "node:assert/strict";
import { planRoute } from "../bin/specialist-route.mjs";

const base = Object.freeze({
  ready: true, targetAllowed: true, budgetOk: true, checkpointValid: true,
  sessionVerified: true, contextUsed: 59, contextLimit: 100,
  costs: Object.freeze({fresh: 2, resume: 1, compact: 0.5}),
});
const plan = options => planRoute({ ...base, ...options });

test("no authority implied by a partial receipt or truthy flags", () => {
  assert.equal(planRoute().route, "blocked");
  assert.equal(plan({ready: "true", localVerified: true}).route, "blocked");
  assert.equal(planRoute({ready: true, localVerified: true}).route, "local");
  for (const key of ["budgetOk", "checkpointValid", "targetAllowed"]) {
    for (const value of [false, "true", 1, undefined]) {
      const r = plan({[key]: value, localVerified: "partial"});
      assert.equal(r.route, "blocked");
      assert.equal(r.estimatedCost, null);
    }
  }
});

test("preview favors measured savings only on verified sessions", () => {
  assert.deepEqual(planRoute(base), {
    route: "resume", preview: true, reasons: ["continue", "resume-cheaper"], estimatedCost: 1,
  });
  assert.ok(plan({changed: true}).reasons.includes("refresh-references"));
  for (const v of [{sessionVerified: false}, {changed: "unknown"}, {contextLimit: 0},
    {contextUsed: -1}, {contextUsed: null}, {contextUsed: 3.5}, {contextLimit: Infinity},
    {costs: {fresh: 1, resume: 1}}, {costs: {fresh: 1, resume: -1}}])
    assert.equal(plan(v).route, "fresh");
  const r = plan({costs: undefined});
  assert.equal(r.route, "fresh");
  assert.equal(r.estimatedCost, null);
  assert.ok(r.reasons.includes("price-unknown"));
});

test("pressure respects project thresholds, explicit opt-in and hard limits", () => {
  const pressure = {contextUsed: 60, compactAllowed: true};
  assert.equal(plan(pressure).route, "compact");
  assert.equal(plan({contextUsed: 60}).route, "fresh");
  for (const v of [{contextUsed: 85}, {contextUsed: 101}, {preparePct: 30, stopPct: 60},
    {preparePct: 85}, {stopPct: NaN}, {compactAllowed: "true"},
    {costs: {fresh: 2, resume: 1}}, {costs: {fresh: 2, resume: 1, compact: 1}}])
    assert.equal(plan({...pressure, ...v}).route, "fresh");
});
