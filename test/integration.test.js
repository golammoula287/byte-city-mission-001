"use strict";

// Integration: the REAL engine + ledger (M2) with the REAL facts + evaluator (M3), replaying whole nights.
// Only the compiler is replaced: each ruleset version maps to a hand-compiled ruleset written from its English text.
// Every graded field of every response is compared (explanation is not graded and is skipped).
// HTTP, ordering and duplicates (M1) and the English compiler (M4) are covered by their own tests.

process.env.NODE_ENV = "test"; // ledger invariant violations throw

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const engine = require("../src/engine");
const facts = require("../src/facts");
const evaluator = require("../src/evaluator");

const L = (fact, op, value) => ({ fact, op, value });
const rule = (id, priority, enabled, when, decision, reason, freeze, stop) => ({
  id, priority, enabled, when, then: { decision, reason, freeze }, stop,
});

// Hand-compiled rules, keyed by ruleset version (Rule Language §1.7 for R-1/R-2).
const ATO_02 = rule("R-ATO-02", 10, true, { all: [
  L("f.mins_since_sim_swap", "lte", 60),
  L("counterparty.is_new", "eq", true),
  { any: [L("event.amount", "gte", 50000), L("f.out_count_10m", "gte", 1)] },
] }, "DECLINE", "ACCOUNT_TAKEOVER", true, true);

const COMPILED = {
  "R-1": [ATO_02],
  "R-2": [ATO_02, rule("R-ATO-03", 20, true, { all: [
    L("f.failed_logins_45m", "gte", 2), L("f.mins_since_sim_swap", "lte", 60),
  ] }, "HOLD", "ACCOUNT_TAKEOVER", false, false)],
  "T1-R1": [
    rule("R-MULE-01", 10, true, { all: [
      L("event.type", "eq", "TRANSFER"), L("event.rail", "eq", "INTERNAL"), L("event.amount", "gte", 20000),
    ] }, "HOLD", "MULE_ACTIVITY", false, false),
    rule("R-CASH-02", 20, true, L("f.cashouts_10m", "gte", 2), "DECLINE", "MULE_ACTIVITY", true, true),
    rule("R-OFF-03", 5, false, L("event.amount", "gte", 1), "DECLINE", "CARD_TESTING", false, true),
  ],
  "T2-R1": [
    rule("R-ATO-10", 10, true, L("f.failed_logins_30m", "gte", 2), "HOLD", "ACCOUNT_TAKEOVER", false, false),
    rule("R-SE-20", 20, true, { all: [
      L("counterparty.is_new", "eq", true), L("event.amount", "gt", 40000),
    ] }, "DECLINE", "SOCIAL_ENGINEERING_SCAM", false, false),
    rule("R-OK-05", 5, true, L("event.amount", "lt", 500), "APPROVE", "NONE", false, true),
  ],
  "T2-R2": [rule("R-CARD-30", 10, true, L("f.card_30m", "gte", 1), "HOLD", "CARD_TESTING", false, false)],
};

engine.__setDeps({
  compileRuleset: async (raw) =>
    COMPILED[raw.version] ? { version: raw.version, default: raw.default, rules: COMPILED[raw.version] } : null,
  getFact: facts.getFact,
  computeFacts: facts.computeFacts,
  evaluate: evaluator.evaluate,
  factKeywords: evaluator.factKeywords,
});

const graded = (body) => {
  const copy = { ...body };
  delete copy.explanation;
  return copy;
};

const NIGHTS = [
  "docs/spec/night0.json",
  "test/nights/T-01-ledger-verdicts-freeze.json",
  "test/nights/T-02-multimatch-capacity-features.json",
];

for (const file of NIGHTS) {
  test(`integration ${path.basename(file)}: real engine + facts + evaluator give every graded field`, async () => {
    const doc = require(path.join(__dirname, "..", file));
    // The engine sees each seq once, in order, and never an invalid (400) or stale (409) event: that is M1's job.
    const bySeq = new Map();
    for (const d of doc.deliveries) {
      if (d.status === 400 || d.status === 409) continue;
      if (!bySeq.has(d.event.seq)) bySeq.set(d.event.seq, d);
    }
    const ordered = [...bySeq.values()].sort((a, b) => a.event.seq - b.event.seq);
    assert.ok(ordered.length > 0, "night has deliveries");

    let night;
    let factChecks = 0;
    for (const d of ordered) {
      const r = d.event.type === "SESSION_START"
        ? await engine.startNight(d.event)
        : await engine.processEvent(night, d.event);
      if (r.night) night = r.night;
      const where = `${file} seq ${d.event.seq} (${d.event.type})`;
      assert.equal(r.status, d.status, `${where} status`);
      assert.deepEqual(graded(r.body), graded(d.body), `${where} body`);
      if (d.body.facts) factChecks += Object.keys(d.body.facts).length;
      if (typeof d.body.explanation === "string") assert.equal(typeof r.body.explanation, "string", `${where} explanation`);
    }
    assert.ok(factChecks > 0, `${file} checks at least one fact value`);
  });
}
