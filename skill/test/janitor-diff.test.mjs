import test from "node:test";
import assert from "node:assert/strict";
import { prepareDiff } from "../bin/janitor-diff.mjs";
import { diffLines } from "../bin/janitor-diff-lines.mjs";

const rule = { source: "settings.js", symbol: "perMission", target: "doc.md",
  topic: "Limite de achados por missão", anchor: "resultados", aliases: ["achados"] };
const sentence = "O limite por missão é de 5 achados.";
const guide = "# Guia\n" + sentence;
async function fixture(text = guide) {
  let n = 5;
  const calls = [];
  const options = { enabled: true, guard() {}, clock: () => "2026-12-15T12", read: () => text,
    setting: () => ({ head: String(n), before: 5, after: n }), reserve: () => true,
    select(payload, { model }) { calls.push(model); return { choice: 1 }; } };
  const run = extra => prepareDiff(".", rule, { ...options, ...extra });
  options.previous = (await run({ enrolling: true })).state;
  n = 7;
  return { run, calls, options };
}

test("alias, manual heading, entire document and concurrent edits", async () => {
  const { run, calls, options } = await fixture();
  assert.equal((await run({ read: () => guide.replace("Guia", "Plano") })).report.status, "manual");
  assert.equal((await run({ enabled: false })).report.status, "disabled");
  assert.equal(calls.length, 0);
  assert.equal((await run()).after, guide.replace("5", "7"));
  const whole = await fixture(sentence);
  assert.equal((await whole.run()).report.status, "refused");
  assert.equal(whole.calls.length, 0);
  let changed = false;
  await assert.rejects(run({ read: () => options.read() + (changed ? "!" : ""),
    select() { changed = true; return { choice: 1 }; } }), /changed/);
});

test("fallback consumes a separate slot and can only suggest", async () => {
  const { run, calls, options } = await fixture();
  let slots = 0;
  const answer = await run({ reserve: () => ++slots <= 2, select(p, o) {
    if (o.model === "inkling-2-small") throw Error("busy");
    return options.select(p, o);
  } });
  assert.equal(slots, 2);
  assert.deepEqual(calls, ["gpt-oss-120b"]);
  assert.equal(answer.report.status, "suggested");
  assert.equal(answer.report.line, 2);
  assert.equal(answer.after, guide);
  assert.equal((await run({ previous: answer.state })).report.attempts.length, 0);
  assert.equal((await run({ clock: () => "2027-01-14T01" })).report.status, "suggested");
});

test("no duplicate spend on abstention or exhaustion", async () => {
  const { run, calls } = await fixture();
  const abstain = await run({ select: () => ({ choice: 0 }) });
  assert.equal(abstain.report.attempts.length, 1);
  assert.equal((await run({ previous: abstain.state })).report.status, "uncertain");
  const blocked = await run({ reserve: () => false });
  assert.equal((await run({ previous: blocked.state })).report.status, "budget");
  assert.equal(calls.length, 0);
  assert.equal((await run({ previous: blocked.state, clock: () => "2026-12-15T13" })).report.status, "updated");
});

test("default declarations, flags and indirect references respect scope", () => {
  for (const text of ["By default, the client sets retries to 3.", "The retries option defaults to 3.",
    "Por padrão, o cliente atribui 3 à opção retries.", "A opção retries vem configurada de fábrica com o valor 3.",
    "A fresh installation uses 3 as the default value of retries."]) {
    assert.equal(diffLines(text, "retries", 3, "Default retries").length, 1, text);
  }
  for (const text of ["The minimum allowed value for retries is 3.", "The default delay between retries is 3 seconds.",
    "An example of retries is 3.", "The default value for other-retries is 3."]) {
    assert.equal(diffLines(text, "retries", 3, "Default retries").length, 0, text);
  }
  assert.equal(diffLines("Sem --interval, o editor salva a cada 3 minutos.", "--interval", 3).length, 1);
  assert.equal(diffLines("A largura padrão das fotos (--width) é 3 px.", "--width", 3).length, 1);
});
