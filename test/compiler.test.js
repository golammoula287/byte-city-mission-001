"use strict";

// These tests exercise the provider (Groq) path, so parser-first is switched off here.
// Parser-first and the token budget are tested in test/compiler-budget.test.js.
process.env.COMPILER_PARSER_FIRST = "0";

const test = require("node:test");
const assert = require("node:assert/strict");
const { validateCompiledRule, validCondition } = require("../src/compiler/check");
const fallback = require("../src/compiler/fallback");
const llm = require("../src/compiler/llm");
const compiler = require("../src/compiler");
const cases = require("./compiler/cases.json");
const benchmarks = require("./compiler/benchmarks.json");

const valid = {
  when: { fact: "event.amount", op: "gte", value: 100 },
  then: { decision: "HOLD", reason: "MULE_ACTIVITY", freeze: false },
  stop: false
};

function ruleset(text, id = "r", extra = {}) {
  return {
    version: "test",
    default: { decision: "APPROVE", reason: "NONE" },
    rules: [{ id, priority: 10, enabled: true, text }, ...(extra.rules || [])]
  };
}

test("structural validator accepts official nodes and is_missing without value", () => {
  assert.equal(validateCompiledRule(valid), true);
  assert.equal(validateCompiledRule({ ...valid, when: { fact: "event.memo", op: "is_missing" } }), true);
  assert.equal(validateCompiledRule({ ...valid, when: { fact: "event.memo", op: "is_missing", value: {} } }), false);
  assert.equal(validCondition({ all: [] }), true);
  assert.equal(validCondition({ any: [] }), true);
  assert.equal(validCondition({ fact: "undefined.failed_logins_10m", op: "gte", value: 2 }), true);
  assert.equal(validCondition({ fact: "event.amount", op: "gte", value: 9007199254740991 }), true);
  assert.equal(validCondition({ fact: "event.amount", op: "gte", value: 9007199254740992 }), false);
  assert.equal(validCondition({ fact: "event.amount", op: "eq", value: 1.5 }), false);
});

test("structural validator rejects malformed operators, facts, depth, and illegal freeze", () => {
  assert.equal(validateCompiledRule({ ...valid, when: { fact: "event.not_allowed", op: "eq", value: 1 } }), false);
  assert.equal(validCondition({ fact: "event.amount", op: "gte", value: "100" }), false);
  assert.equal(validCondition({ fact: "event.amount", op: "eq", value: 1, extra: true }), false);
  let deep = { fact: "event.amount", op: "eq", value: 1 };
  for (let i = 0; i < 6; i += 1) deep = { not: deep };
  assert.equal(validCondition(deep), false);
  assert.equal(validateCompiledRule({ ...valid, then: { ...valid.then, decision: "HOLD", freeze: true } }), false);
});

test("deterministic outcomes and conditions match all hand-authored fixtures exactly", () => {
  for (const [index, item] of cases.entries()) {
    assert.deepEqual(fallback.extractOutcome(item.text), {
      decision: item.expected.then.decision,
      reason: item.expected.then.reason,
      freeze: item.expected.then.freeze,
      stop: item.expected.stop
    }, `outcome fixture ${index + 1}`);
    assert.deepEqual(fallback.compileRule(item.text), item.expected, `condition fixture ${index + 1}`);
    assert.equal(validateCompiledRule(item.expected), true, `structural fixture ${index + 1}`);
  }
});

test("R-1 and both R-2 rules translate to the official structures", () => {
  assert.deepEqual(fallback.compileRule(cases[37].text), cases[37].expected);
  assert.deepEqual(fallback.compileRule(cases[38].text), cases[38].expected);
  assert.deepEqual(fallback.compileRule(cases[39].text), cases[39].expected);
});

test("live benchmark includes Night 0, hand-night, and ten unseen paraphrases", () => {
  const groups = benchmarks.reduce((output, sample) => {
    (output[sample.source] ||= []).push(sample);
    return output;
  }, {});
  assert.equal(groups.night0.length, 3);
  assert.equal(groups["test-night"].length, 6);
  assert.equal(groups["fresh-paraphrase"].length, 10);
  for (const sample of benchmarks) {
    assert.equal(validateCompiledRule(sample.expected), true, sample.id);
    if (sample.source === "fresh-paraphrase") {
      assert.equal(cases.some(({ text }) => text === sample.text), false, `${sample.id} must be new to the curated fixture set`);
    }
  }
});

test("compileRuleset sorts by priority and code-point ID and preserves disabled rules", async () => {
  const texts = cases.slice(0, 3);
  const raw = ruleset(texts[0].text, "z", { rules: [
    { id: "b", priority: 1, enabled: true, text: texts[1].text },
    { id: "a", priority: 1, enabled: true, text: texts[2].text },
    { id: "disabled", priority: 0, enabled: false, text: "never compile me" }
  ] });
  const original = structuredClone(raw);
  const compiled = await compiler.compileRuleset(raw);
  assert.deepEqual(raw, original);
  assert.deepEqual(compiled.rules.map(({ id }) => id), ["disabled", "a", "b", "z"]);
  assert.deepEqual(compiled.rules[0], { id: "disabled", priority: 0, enabled: false, when: null, then: null, stop: false });
});

test("concurrent ruleset callers share one in-flight batch Groq request", async () => {
  const original = llm.compileBatch;
  const priorKey = process.env.GROQ_API_KEY;
  const priorModel = process.env.GROQ_MODEL;
  process.env.GROQ_API_KEY = "offline-test-key";
  process.env.GROQ_MODEL = "offline-test-model";
  let calls = 0;
  llm.compileBatch = async (items) => {
    calls += 1;
    await new Promise((resolve) => setTimeout(resolve, 40));
    return { ok: true, candidate: { rules: [{ id: items[0].id, ...cases[3].expected }] } };
  };
  try {
    const raw = ruleset(cases[3].text, "shared");
    const [left, right] = await Promise.all([compiler.compileRuleset(raw), compiler.compileRuleset(raw)]);
    assert.deepEqual(left, right);
    assert.equal(calls, 1);
  } finally {
    llm.compileBatch = original;
    if (priorKey === undefined) delete process.env.GROQ_API_KEY; else process.env.GROQ_API_KEY = priorKey;
    if (priorModel === undefined) delete process.env.GROQ_MODEL; else process.env.GROQ_MODEL = priorModel;
  }
});

test("three uncached rules use one batch request and a missing item falls back per rule", async () => {
  const original = llm.compileBatch;
  const priorKey = process.env.GROQ_API_KEY;
  const priorModel = process.env.GROQ_MODEL;
  process.env.GROQ_API_KEY = "offline-test-key";
  process.env.GROQ_MODEL = "offline-test-model";
  let calls = 0;
  llm.compileBatch = async (items) => {
    calls += 1;
    assert.equal(items.length, 3);
    return { ok: true, candidate: { rules: [
      { id: items[0].id, ...cases[4].expected },
      { id: items[2].id, ...cases[6].expected }
    ] } };
  };
  try {
    const raw = ruleset(cases[4].text, "batch-1", { rules: [
      { id: "batch-2", priority: 20, enabled: true, text: cases[5].text },
      { id: "batch-3", priority: 30, enabled: true, text: cases[6].text }
    ] });
    const debug = await compiler.compileDebug(raw);
    assert.equal(calls, 1);
    assert.deepEqual(debug.compiled.rules.map(({ when }) => when), [cases[4].expected.when, cases[5].expected.when, cases[6].expected.when]);
    assert.equal(debug.perRule.find(({ id }) => id === "batch-2").source, "fallback");
  } finally {
    llm.compileBatch = original;
    if (priorKey === undefined) delete process.env.GROQ_API_KEY; else process.env.GROQ_API_KEY = priorKey;
    if (priorModel === undefined) delete process.env.GROQ_MODEL; else process.env.GROQ_MODEL = priorModel;
  }
});

test("five uncached rules compile in one fast provider batch", async () => {
  const original = llm.compileBatch;
  const priorKey = process.env.GROQ_API_KEY;
  const priorModel = process.env.GROQ_MODEL;
  process.env.GROQ_API_KEY = "offline-test-key";
  process.env.GROQ_MODEL = "offline-test-model";
  let calls = 0;
  llm.compileBatch = async (items) => {
    calls += 1;
    return { ok: true, candidate: { rules: items.map((item) => {
      const fixture = cases.find((entry) => entry.text === item.text);
      return { id: item.id, ...fixture.expected };
    }) } };
  };
  try {
    const selected = cases.slice(7, 12);
    const raw = {
      version: "five-rule-batch",
      default: { decision: "APPROVE", reason: "NONE" },
      rules: selected.map((item, index) => ({ id: `five-${index}`, priority: index + 1, enabled: true, text: item.text }))
    };
    const started = performance.now();
    const compiled = await compiler.compileRuleset(raw);
    const elapsed = performance.now() - started;
    assert.ok(compiled);
    assert.equal(calls, 1);
    assert.ok(elapsed < 6000, `five-rule batch took ${elapsed.toFixed(1)} ms`);
  } finally {
    llm.compileBatch = original;
    if (priorKey === undefined) delete process.env.GROQ_API_KEY; else process.env.GROQ_API_KEY = priorKey;
    if (priorModel === undefined) delete process.env.GROQ_MODEL; else process.env.GROQ_MODEL = priorModel;
  }
});

test("provider concurrency is capped at four simultaneous ruleset batches", async () => {
  const original = llm.compileBatch;
  const priorKey = process.env.GROQ_API_KEY;
  const priorModel = process.env.GROQ_MODEL;
  process.env.GROQ_API_KEY = "offline-test-key";
  process.env.GROQ_MODEL = "offline-test-model";
  let active = 0;
  let maximum = 0;
  llm.compileBatch = async () => {
    active += 1;
    maximum = Math.max(maximum, active);
    await new Promise((resolve) => setTimeout(resolve, 30));
    active -= 1;
    return null;
  };
  try {
    const jobs = Array.from({ length: 6 }, (_, index) => compiler.compileRuleset(ruleset(`Opaque concurrency case ${index} with unsupported wording.`, `parallel-${index}`)));
    const results = await Promise.all(jobs);
    assert.ok(results.every(Boolean));
    assert.equal(maximum, 4);
  } finally {
    llm.compileBatch = original;
    if (priorKey === undefined) delete process.env.GROQ_API_KEY; else process.env.GROQ_API_KEY = priorKey;
    if (priorModel === undefined) delete process.env.GROQ_MODEL; else process.env.GROQ_MODEL = priorModel;
  }
});

test("a batch is retried once when a candidate drops a number or quoted literal", async () => {
  const original = llm.compileBatch;
  const priorKey = process.env.GROQ_API_KEY;
  const priorModel = process.env.GROQ_MODEL;
  process.env.GROQ_API_KEY = "offline-test-key";
  process.env.GROQ_MODEL = "offline-test-model";
  const text = 'If the transfer rail is "NPSB-712" and the amount is at least 77 Taka, hold it for the analysts as mule activity and keep checking the rest.';
  const expected = {
    when: { all: [
      { fact: "event.rail", op: "eq", value: "NPSB-712" },
      { fact: "event.amount", op: "gte", value: 77 }
    ] },
    then: { decision: "HOLD", reason: "MULE_ACTIVITY", freeze: false },
    stop: false
  };
  let calls = 0;
  llm.compileBatch = async (items, options = {}) => {
    calls += 1;
    if (calls === 1) return { ok: true, candidate: { rules: [{ id: items[0].id, ...{ ...expected, when: { fact: "event.amount", op: "gte", value: 76 } } }] } };
    assert.ok(options.retryIssues);
    return { ok: true, candidate: { rules: [{ id: items[0].id, ...expected }] } };
  };
  try {
    const compiled = await compiler.compileRuleset(ruleset(text, "literal-retry"));
    assert.deepEqual(compiled.rules[0].when, expected.when);
    assert.equal(calls, 2);
  } finally {
    llm.compileBatch = original;
    if (priorKey === undefined) delete process.env.GROQ_API_KEY; else process.env.GROQ_API_KEY = priorKey;
    if (priorModel === undefined) delete process.env.GROQ_MODEL; else process.env.GROQ_MODEL = priorModel;
  }
});

test("a retry that still drops a required literal is discarded in favor of the parser", async () => {
  const original = llm.compileBatch;
  const priorKey = process.env.GROQ_API_KEY;
  const priorModel = process.env.GROQ_MODEL;
  process.env.GROQ_API_KEY = "offline-test-key";
  process.env.GROQ_MODEL = "offline-test-model";
  const text = cases[3].text.replace("50000", "50001");
  const expected = structuredClone(cases[3].expected);
  expected.when.value = 50001;
  let calls = 0;
  llm.compileBatch = async (items) => {
    calls += 1;
    return { ok: true, candidate: { rules: [{ id: items[0].id, ...{
      ...expected,
      when: { ...expected.when, value: 50000 }
    } }] } };
  };
  try {
    const compiled = await compiler.compileRuleset(ruleset(text, "literal-retry-reject"));
    assert.equal(calls, 2);
    assert.deepEqual(compiled.rules[0].when, expected.when);
  } finally {
    llm.compileBatch = original;
    if (priorKey === undefined) delete process.env.GROQ_API_KEY; else process.env.GROQ_API_KEY = priorKey;
    if (priorModel === undefined) delete process.env.GROQ_MODEL; else process.env.GROQ_MODEL = priorModel;
  }
});

test("quoted values must be present in conditions even when they match an outcome word", async () => {
  const original = llm.compileBatch;
  const priorKey = process.env.GROQ_API_KEY;
  const priorModel = process.env.GROQ_MODEL;
  process.env.GROQ_API_KEY = "offline-test-key";
  process.env.GROQ_MODEL = "offline-test-model";
  const text = 'If the transfer rail equals "HOLD", hold it for the analysts as mule activity and keep checking the rest.';
  const expected = fallback.compileRule(text);
  let calls = 0;
  llm.compileBatch = async (items) => {
    calls += 1;
    const candidate = calls === 1
      ? { ...expected, when: { fact: "event.rail", op: "eq", value: "RTGS" } }
      : expected;
    return { ok: true, candidate: { rules: [{ id: items[0].id, ...candidate }] } };
  };
  try {
    const compiled = await compiler.compileRuleset(ruleset(text, "literal-outcome-collision"));
    assert.equal(calls, 2);
    assert.deepEqual(compiled.rules[0].when, expected.when);
  } finally {
    llm.compileBatch = original;
    if (priorKey === undefined) delete process.env.GROQ_API_KEY; else process.env.GROQ_API_KEY = priorKey;
    if (priorModel === undefined) delete process.env.GROQ_MODEL; else process.env.GROQ_MODEL = priorModel;
  }
});

test("age-band ranges keep both endpoints without inventing a negative number", async () => {
  const original = llm.compileBatch;
  const priorKey = process.env.GROQ_API_KEY;
  const priorModel = process.env.GROQ_MODEL;
  process.env.GROQ_API_KEY = "offline-test-key";
  process.env.GROQ_MODEL = "offline-test-model";
  const text = "If the customer is aged 18-25, hold it for the analysts as an account takeover and keep checking the rest.";
  const expected = {
    when: { fact: "event.customer.age_band", op: "eq", value: "18-25" },
    then: { decision: "HOLD", reason: "ACCOUNT_TAKEOVER", freeze: false },
    stop: false
  };
  let calls = 0;
  llm.compileBatch = async (items) => {
    calls += 1;
    return { ok: true, candidate: { rules: [{ id: items[0].id, ...expected }] } };
  };
  try {
    const compiled = await compiler.compileRuleset(ruleset(text, "age-range"));
    assert.equal(calls, 1, "a range separator must not trigger a literal retry");
    assert.deepEqual(compiled.rules[0].when, expected.when);
  } finally {
    llm.compileBatch = original;
    if (priorKey === undefined) delete process.env.GROQ_API_KEY; else process.env.GROQ_API_KEY = priorKey;
    if (priorModel === undefined) delete process.env.GROQ_MODEL; else process.env.GROQ_MODEL = priorModel;
  }
});

test("a literal-rejected LLM answer is retained when the deterministic parser cannot translate", async () => {
  const original = llm.compileBatch;
  const priorKey = process.env.GROQ_API_KEY;
  const priorModel = process.env.GROQ_MODEL;
  process.env.GROQ_API_KEY = "offline-test-key";
  process.env.GROQ_MODEL = "offline-test-model";
  const text = 'If the dormant interval is described as "BRIEF SPELL", hold it for the analysts as mule activity and keep checking the rest.';
  const candidate = {
    when: { fact: "undefined.dormant_interval", op: "eq", value: "SHORT SPELL" },
    then: { decision: "HOLD", reason: "MULE_ACTIVITY", freeze: false },
    stop: false
  };
  assert.equal(fallback.compileRule(text), null);
  let calls = 0;
  llm.compileBatch = async (items, options = {}) => {
    calls += 1;
    if (calls === 2) assert.ok(options.retryIssues);
    return { ok: true, candidate: { rules: [{ id: items[0].id, ...candidate }] } };
  };
  try {
    const debug = await compiler.compileDebug(ruleset(text, "undefined-window-retained"));
    assert.equal(calls, 2, "retry the literal check once");
    assert.deepEqual(debug.compiled.rules[0].when, candidate.when);
    assert.equal(debug.perRule[0].source, "llm");
  } finally {
    llm.compileBatch = original;
    if (priorKey === undefined) delete process.env.GROQ_API_KEY; else process.env.GROQ_API_KEY = priorKey;
    if (priorModel === undefined) delete process.env.GROQ_MODEL; else process.env.GROQ_MODEL = priorModel;
  }
});

test("adjudication stays off by default and batches conflicts only when explicitly enabled", async () => {
  const originalCompile = llm.compileBatch;
  const originalAdjudicate = llm.adjudicateBatch;
  const priorKey = process.env.GROQ_API_KEY;
  const priorModel = process.env.GROQ_MODEL;
  const priorAdjudicate = process.env.COMPILER_ADJUDICATE;
  process.env.GROQ_API_KEY = "offline-test-key";
  process.env.GROQ_MODEL = "offline-test-model";
  delete process.env.COMPILER_ADJUDICATE;
  let adjudicationCalls = 0;
  llm.compileBatch = async (items) => ({ ok: true, candidate: { rules: items.map((item) => {
    const local = fallback.compileRule(item.text);
    return { id: item.id, ...local, when: { ...local.when, op: "lt" } };
  }) } });
  llm.adjudicateBatch = async (items) => {
    adjudicationCalls += 1;
    return { ok: true, candidate: { rules: items.map((item) => ({ id: item.id, ...item.local })) } };
  };
  try {
    const disabledText = "If the transfer amount is no more than 15101 Taka, hold it for the analysts as a dormant reactivation and keep checking the rest.";
    const disabled = await compiler.compileDebug(ruleset(disabledText, "adjudication-off"));
    assert.equal(disabled.compiled.rules[0].when.op, "lt", "unadjudicated disagreement follows the validated LLM candidate");
    assert.equal(adjudicationCalls, 0);

    process.env.COMPILER_ADJUDICATE = "1";
    const enabledTextA = "If the transfer amount is no more than 15102 Taka, hold it for the analysts as a dormant reactivation and keep checking the rest.";
    const enabledTextB = "If the transfer amount is no more than 15103 Taka, hold it for the analysts as a dormant reactivation and keep checking the rest.";
    const raw = ruleset(enabledTextA, "adjudication-a", { rules: [
      { id: "adjudication-b", priority: 20, enabled: true, text: enabledTextB }
    ] });
    const enabled = await compiler.compileDebug(raw);
    assert.equal(adjudicationCalls, 1);
    assert.ok(enabled.perRule.every(({ source }) => source === "adjudicated"));
    assert.deepEqual(enabled.compiled.rules.map(({ when }) => when), [
      fallback.compileRule(enabledTextA).when,
      fallback.compileRule(enabledTextB).when
    ]);
  } finally {
    llm.compileBatch = originalCompile;
    llm.adjudicateBatch = originalAdjudicate;
    if (priorKey === undefined) delete process.env.GROQ_API_KEY; else process.env.GROQ_API_KEY = priorKey;
    if (priorModel === undefined) delete process.env.GROQ_MODEL; else process.env.GROQ_MODEL = priorModel;
    if (priorAdjudicate === undefined) delete process.env.COMPILER_ADJUDICATE; else process.env.COMPILER_ADJUDICATE = priorAdjudicate;
  }
});

test("failed batch translation is not cached, and compiles as an explicit never-match rule", async () => {
  const original = llm.compileBatch;
  const priorKey = process.env.GROQ_API_KEY;
  const priorModel = process.env.GROQ_MODEL;
  process.env.GROQ_API_KEY = "offline-test-key";
  process.env.GROQ_MODEL = "offline-test-model";
  let calls = 0;
  llm.compileBatch = async (items) => {
    calls += 1;
    return calls === 1 ? null : { ok: true, candidate: { rules: [{ id: items[0].id, ...cases[5].expected }] } };
  };
  try {
    const raw = ruleset("Opaque rule wording with no supported condition.", "opaque");
    const first = await compiler.compileRuleset(raw);
    assert.deepEqual(first.rules[0].when, { any: [] });
    const second = await compiler.compileRuleset(raw);
    assert.deepEqual(second.rules[0].when, cases[5].expected.when);
    assert.equal(calls, 2);
  } finally {
    llm.compileBatch = original;
    if (priorKey === undefined) delete process.env.GROQ_API_KEY; else process.env.GROQ_API_KEY = priorKey;
    if (priorModel === undefined) delete process.env.GROQ_MODEL; else process.env.GROQ_MODEL = priorModel;
  }
});

test("late provider replies cannot replace the deadline fallback result", async () => {
  const original = llm.compileBatch;
  const priorKey = process.env.GROQ_API_KEY;
  const priorModel = process.env.GROQ_MODEL;
  process.env.GROQ_API_KEY = "offline-test-key";
  process.env.GROQ_MODEL = "offline-test-model";
  llm.compileBatch = async () => {
    await new Promise((resolve) => setTimeout(resolve, 5800));
    return { ok: true, candidate: valid };
  };
  try {
    const compiled = await compiler.compileRuleset(ruleset("Opaque delayed rule wording.", "late"));
    assert.ok(compiled);
    assert.deepEqual(compiled.rules[0].when, { any: [] });
    await new Promise((resolve) => setTimeout(resolve, 450));
    assert.deepEqual(compiled.rules[0].when, { any: [] });
  } finally {
    llm.compileBatch = original;
    if (priorKey === undefined) delete process.env.GROQ_API_KEY; else process.env.GROQ_API_KEY = priorKey;
    if (priorModel === undefined) delete process.env.GROQ_MODEL; else process.env.GROQ_MODEL = priorModel;
  }
});

test("Groq JSON extractor rejects multiple objects and accepts one balanced object", () => {
  assert.deepEqual(llm.extractSingleObject(`prefix {"when":{"any":[]},"stop":false} suffix`), { when: { any: [] }, stop: false });
  assert.equal(llm.extractSingleObject(`{"a":1} {"b":2}`), null);
  assert.equal(llm.extractSingleObject(`{"a":`), null);
});

test("Groq failures return null without exposing response contents", async () => {
  const response = await llm.callGroq([], { key: "offline", model: "offline", fetchImpl: async () => ({ ok: false, status: 503 }) });
  assert.deepEqual(response, { ok: false, status: 503, retryAfterMs: 0 });
});

test("debug compilation reports each real source and duration without a second inference", async () => {
  const original = llm.compileBatch;
  const priorKey = process.env.GROQ_API_KEY;
  const priorModel = process.env.GROQ_MODEL;
  process.env.GROQ_API_KEY = "offline-test-key";
  process.env.GROQ_MODEL = "offline-test-model";
  let calls = 0;
  llm.compileBatch = async (items) => { calls += 1; return { ok: true, candidate: { rules: items.map((item) => ({ id: item.id, ...cases[7].expected })) } }; };
  try {
    const debug = await compiler.compileDebug(ruleset(`${cases[7].text} `, "debug"));
    assert.ok(debug.compiled);
    assert.equal(debug.perRule[0].id, "debug");
    assert.ok(["cache", "agreed", "fallback", "llm"].includes(debug.perRule[0].source));
    assert.equal(calls, 1);
  } finally {
    llm.compileBatch = original;
    if (priorKey === undefined) delete process.env.GROQ_API_KEY; else process.env.GROQ_API_KEY = priorKey;
    if (priorModel === undefined) delete process.env.GROQ_MODEL; else process.env.GROQ_MODEL = priorModel;
  }
});

test("successful rule cache evicts oldest entries at the configured cap", async () => {
  const original = llm.compileBatch;
  const priorKey = process.env.GROQ_API_KEY;
  const priorModel = process.env.GROQ_MODEL;
  delete process.env.GROQ_API_KEY;
  delete process.env.GROQ_MODEL;
  const firstText = "If the transfer amount is at least 8000000 Taka, hold it for the analysts as mule activity and keep checking the rest.";
  const rules = Array.from({ length: 2001 }, (_, index) => ({
    id: `cache-${String(index).padStart(4, "0")}`,
    priority: index,
    enabled: true,
    text: index === 0 ? firstText : `If the transfer amount is at least ${8000000 + index} Taka, hold it for the analysts as mule activity and keep checking the rest.`
  }));
  let calls = 0;
  llm.compileBatch = async (items) => {
    calls += 1;
    return { ok: true, candidate: { rules: items.map((item) => ({ id: item.id, ...fallback.compileRule(item.text) })) } };
  };
  try {
    const large = await compiler.compileRuleset({ version: "cache-fill", default: { decision: "APPROVE", reason: "NONE" }, rules });
    assert.equal(large.rules.length, 2001);
    assert.equal(calls, 0);
    process.env.GROQ_API_KEY = "offline-test-key";
    process.env.GROQ_MODEL = "offline-test-model";
    const retried = await compiler.compileRuleset(ruleset(firstText, "after-cache-eviction"));
    assert.ok(retried);
    assert.equal(calls, 1, "the oldest successful entry should have been evicted");
  } finally {
    llm.compileBatch = original;
    if (priorKey === undefined) delete process.env.GROQ_API_KEY; else process.env.GROQ_API_KEY = priorKey;
    if (priorModel === undefined) delete process.env.GROQ_MODEL; else process.env.GROQ_MODEL = priorModel;
  }
});

test("429 opens the Groq circuit and subsequent rules use the deterministic parser", async () => {
  const original = llm.compileBatch;
  const priorKey = process.env.GROQ_API_KEY;
  const priorModel = process.env.GROQ_MODEL;
  process.env.GROQ_API_KEY = "offline-test-key";
  process.env.GROQ_MODEL = "offline-test-model";
  let calls = 0;
  llm.compileBatch = async () => {
    calls += 1;
    return { ok: false, status: 429, retryAfterMs: 60000 };
  };
  try {
    const first = await compiler.compileRuleset(ruleset("Opaque 429 breaker wording for this unique test.", "rate-limited"));
    assert.ok(first);
    assert.equal(compiler.getStats().circuitOpen, true);
    const before = calls;
    const second = await compiler.compileRuleset(ruleset("Opaque second circuit fallback wording.", "circuit-fallback"));
    assert.ok(second);
    assert.equal(calls, before);
  } finally {
    llm.compileBatch = original;
    if (priorKey === undefined) delete process.env.GROQ_API_KEY; else process.env.GROQ_API_KEY = priorKey;
    if (priorModel === undefined) delete process.env.GROQ_MODEL; else process.env.GROQ_MODEL = priorModel;
  }
});
