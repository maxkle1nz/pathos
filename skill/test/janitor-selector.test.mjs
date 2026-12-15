import test from "node:test";
import assert from "node:assert/strict";
import { conflictingFacts } from "../bin/janitor-model.mjs";

test("a proposed time for the opposite event cannot be accepted", () => {
  const options = ["The shop opens at ten.", "Parking is available on Fridays."];
  assert.equal(conflictingFacts(options, 1, "Which local time does the shop close?"), true);
  assert.equal(conflictingFacts(options, 1, "When does the shop open?"), false);
  assert.equal(conflictingFacts(["A loja abre às dez.", "Temos estacionamento."], 1, "Quando a loja fecha?"), true);
});

test("contradictory durations or negations cause abstention even with a valid choice", () => {
  for (const options of [
    ["Devoluções em sete dias.", "Devoluções em trinta dias."],
    ["The editor allows writes.", "The editor never allows writes."],
    ["O prazo é de 7 dias.", "O prazo é de 30 dias."],
  ]) {
    assert.equal(conflictingFacts(options, 1), true);
    assert.equal(conflictingFacts(options, 2), true);
  }
});
