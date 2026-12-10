"use strict";

// Parser-first and free-tier token budget (Groq free tier: about 8000 tokens per minute).
const test = require("node:test");
const assert = require("node:assert/strict");
const llm = require("../src/compiler/llm");
const compiler = require("../src/compiler");

process.env.GROQ_API_KEY = "offline-test-key";
process.env.GROQ_MODEL = "offline-test-model";
delete process.env.COMPILER_PARSER_FIRST;

const night0 = require("../docs/spec/night0.json");
const R2 = night0.deliveries.find((d) => d.event.seq === 5).event.rules;
const MULE_TEXT = "If both it's a transfer sent over the INTERNAL rail and the amount is 20000 Taka or more, hold it for the analysts as mule activity, and keep checking the rest.";
const MULE_EXPECTED = {
  when: { all: [{ fact: "event.type", op: "eq", value: "TRANSFER" }, { fact: "event.rail", op: "eq", value: "INTERNAL" }, { fact: "event.amount", op: "gte", value: 20000 }] },
  then: { decision: "HOLD", reason: "MULE_ACTIVITY", freeze: false },
  stop: false,
};
const ruleset = (version, texts) => ({
  version,
  default: { decision: "APPROVE", reason: "NONE" },
  rules: texts.map((text, i) => ({ id: `R-${i + 1}`, priority: 10 * (i + 1), enabled: true, text })),
});

test("rules the parser fully understands compile with zero provider calls", async () => {
  const original = llm.compileBatch;
  let calls = 0;
  llm.compileBatch = async () => { calls += 1; return { ok: false, status: 500 }; };
  try {
    const compiled = await compiler.compileRuleset(R2);
    assert.equal(calls, 0);
    assert.deepEqual(compiled.rules.find((r) => r.id === "R-ATO-03").when, {
      all: [{ fact: "f.failed_logins_45m", op: "gte", value: 2 }, { fact: "f.mins_since_sim_swap", op: "lte", value: 60 }],
    });
  } finally { llm.compileBatch = original; }
});

test("a parse that drops an enum word is not trusted: only that rule goes to the provider", async () => {
  assert.ok(compiler.structureProblems(MULE_TEXT, { when: { fact: "event.amount", op: "gte", value: 20000 } }).length > 0);
  const original = llm.compileBatch;
  const sent = [];
  llm.compileBatch = async (items) => {
    sent.push(...items);
    return { ok: true, candidate: { rules: items.map((item) => ({ id: item.id, ...MULE_EXPECTED })) } };
  };
  try {
    const compiled = await compiler.compileRuleset(ruleset("budget-mule", [
      MULE_TEXT,
      "If the amount is less than 500 Taka, approve it with no fraud reason and don't check any further rules.",
    ]));
    assert.equal(sent.length, 1, "only the untrusted rule is sent");
    assert.equal(sent[0].text, MULE_TEXT);
    assert.deepEqual(compiled.rules.find((r) => r.id === "R-1").when, MULE_EXPECTED.when);
  } finally { llm.compileBatch = original; }
});

test("an exhausted token budget skips the provider instead of earning a 429", async () => {
  const original = llm.compileBatch;
  let calls = 0;
  llm.compileBatch = async (items) => {
    calls += 1;
    return {
      ok: true, rate: { remainingTokens: 50, limitTokens: 8000, resetTokensMs: 60000 }, usedTokens: 2000,
      candidate: { rules: items.map((item) => ({ id: item.id, when: { fact: "undefined.reputation_score", op: "gte", value: 80 },
        then: { decision: "HOLD", reason: "MULE_ACTIVITY", freeze: false }, stop: false })) },
    };
  };
  try {
    await compiler.compileRuleset(ruleset("budget-a", ["If the device reputation score is at least 80, hold it for the analysts as mule activity and keep checking the rest."]));
    assert.equal(calls, 1);
    const before = compiler.getStats().budgetSkipped;
    await compiler.compileRuleset(ruleset("budget-b", ["If the payee reputation score is at least 90, hold it for the analysts as mule activity and keep checking the rest."]));
    assert.equal(calls, 1, "second compile must not call the provider while the budget is empty");
    assert.equal(compiler.getStats().budgetSkipped, before + 1);
  } finally { llm.compileBatch = original; }
});

test("Groq reset durations are parsed", () => {
  assert.equal(llm.parseDuration("28.305s"), 28305);
  assert.equal(llm.parseDuration("10m4.8s"), 604800);
  assert.equal(llm.parseDuration("250ms"), 250);
});

test("enum values from the LLM are corrected to official codes unless the text quotes them", () => {
  const fixed = compiler.normalizeEnums(MULE_TEXT, { when: { all: [
    { fact: "event.type", op: "eq", value: "transfer" }, { fact: "event.rail", op: "in", value: ["internal"] }] } });
  assert.deepEqual(fixed.when, { all: [
    { fact: "event.type", op: "eq", value: "TRANSFER" }, { fact: "event.rail", op: "in", value: ["INTERNAL"] }] });
  const kept = compiler.normalizeEnums('If the rail is "internal", decline it.', { when: { fact: "event.rail", op: "eq", value: "internal" } });
  assert.equal(kept.when.value, "internal");
});
