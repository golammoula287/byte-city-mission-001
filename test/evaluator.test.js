"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { evalCondition, evaluate, combine, factKeywords } = require("../src/evaluator");

const getFrom = (facts) => (k) => (Object.hasOwn(facts, k) ? facts[k] : undefined);
const leaf = (fact, op, value) => ({ fact, op, value });
const ev = (cond, facts) => evalCondition(cond, getFrom(facts));

test("eq / neq are strictly typed", () => {
  assert.equal(ev(leaf("a", "eq", 5), { a: 5 }), true);
  assert.equal(ev(leaf("a", "eq", "5"), { a: 5 }), false);
  assert.equal(ev(leaf("a", "eq", 1), { a: true }), false); // booleans are not numbers
  assert.equal(ev(leaf("a", "eq", true), { a: true }), true);
  assert.equal(ev(leaf("a", "eq", "Cash"), { a: "cash" }), false); // case-sensitive
  assert.equal(ev(leaf("a", "neq", "x"), { a: "y" }), true);
  assert.equal(ev(leaf("a", "neq", "7000"), { a: 7000 }), false); // type mismatch -> false, even for neq
  assert.equal(ev(leaf("a", "eq", null), { a: 1 }), false);
});

test("missing or null facts are false for every op except is_missing", () => {
  for (const op of ["eq", "neq", "gt", "gte", "lt", "lte", "in", "not_in", "contains_any"]) {
    const value = op === "in" || op === "not_in" || op === "contains_any" ? ["x"] : 1;
    assert.equal(ev(leaf("a", op, value), {}), false, op + " missing");
    assert.equal(ev(leaf("a", op, value), { a: null }), false, op + " null");
  }
  assert.equal(ev(leaf("a", "is_missing", null), {}), true);
  assert.equal(ev(leaf("a", "is_missing", null), { a: null }), true);
  assert.equal(ev(leaf("a", "is_missing", null), { a: "" }), false); // "" is present
  assert.equal(ev({ not: leaf("a", "neq", 1) }, {}), true); // not flips the false
});

test("numeric comparisons need numbers on both sides", () => {
  assert.equal(ev(leaf("a", "gte", 50000), { a: 50000 }), true);
  assert.equal(ev(leaf("a", "gt", 50000), { a: 50000 }), false);
  assert.equal(ev(leaf("a", "lte", 60), { a: 60 }), true);
  assert.equal(ev(leaf("a", "lt", 60), { a: 60 }), false);
  assert.equal(ev(leaf("a", "gte", 1), { a: true }), false);
  assert.equal(ev(leaf("a", "gte", 1), { a: "5" }), false);
  assert.equal(ev(leaf("a", "lt", 0), { a: -5 }), true);
  assert.equal(ev(leaf("a", "gt", 2 ** 40), { a: 2 ** 41 }), true); // beyond 32 bits
});

test("in / not_in", () => {
  assert.equal(ev(leaf("a", "in", ["RTGS", "NPSB"]), { a: "NPSB" }), true);
  assert.equal(ev(leaf("a", "in", []), { a: "NPSB" }), false);
  assert.equal(ev(leaf("a", "not_in", []), { a: "NPSB" }), true);
  assert.equal(ev(leaf("a", "not_in", ["BD"]), { a: "BD" }), false);
  assert.equal(ev(leaf("a", "in", [1]), { a: true }), false);
  assert.equal(ev(leaf("a", "in", ["7000"]), { a: 7000 }), false);
  assert.equal(ev(leaf("a", "not_in", ["7000"]), { a: 7000 }), true);
});

test("contains_any: NFC + lower-case both sides", () => {
  assert.equal(ev(leaf("m", "contains_any", ["INVEST"]), { m: "my invest bonus" }), true);
  assert.equal(ev(leaf("m", "contains_any", ["gift"]), { m: "invest" }), false);
  assert.equal(ev(leaf("m", "contains_any", []), { m: "invest" }), false);
  assert.equal(ev(leaf("m", "contains_any", [""]), { m: "anything" }), true);
  assert.equal(ev(leaf("m", "contains_any", [""]), { m: "" }), true);
  assert.equal(ev(leaf("m", "contains_any", ["5"]), { m: 5 }), false); // non-string fact
  // é composed vs decomposed
  assert.equal(ev(leaf("m", "contains_any", ["café"]), { m: "Café bill" }), true);
  assert.equal(ev(leaf("m", "contains_any", ["টাকা"]), { m: "দ্রুত টাকা পাঠান" }), true);
});

test("all / any / not, including empty groups", () => {
  assert.equal(ev({ all: [] }, {}), true);
  assert.equal(ev({ any: [] }, {}), false);
  assert.equal(ev({ not: { any: [] } }, {}), true);
  const c = { all: [leaf("a", "gte", 1), { any: [leaf("b", "eq", true), leaf("c", "gte", 50000)] }] };
  assert.equal(ev(c, { a: 1, b: false, c: 50000 }), true);
  assert.equal(ev(c, { a: 1, b: false, c: 49999 }), false);
});

test("object / array facts are not comparable", () => {
  assert.equal(ev(leaf("a", "eq", "x"), { a: { x: 1 } }), false);
  assert.equal(ev(leaf("a", "contains_any", ["x"]), { a: ["x"] }), false);
  assert.equal(ev(leaf("a", "is_missing", null), { a: { x: 1 } }), false);
});

test("malformed conditions never throw", () => {
  assert.equal(ev(null, {}), false);
  assert.equal(ev({ all: "nope" }, {}), false);
  assert.equal(ev(leaf("a", "bogus", 1), { a: 1 }), false);
  assert.equal(evalCondition(leaf("a", "eq", 1), () => { throw new Error("boom"); }), false);
});

const R = (id, priority, when, decision, reason, opts = {}) => ({
  id, priority, enabled: opts.enabled !== false, when,
  then: { decision, reason, freeze: !!opts.freeze }, stop: !!opts.stop,
});
const T = { fact: "x", op: "eq", value: true };
const F = { fact: "x", op: "eq", value: false };

test("evaluate: priority order, id tie-break by code point, disabled skipped", () => {
  const rs = {
    default: { decision: "APPROVE", reason: "NONE" },
    rules: [
      R("b", 10, T, "HOLD", "MULE_ACTIVITY"),
      R("a", 10, T, "HOLD", "ACCOUNT_TAKEOVER"),
      R("Z", 10, T, "HOLD", "CARD_TESTING"), // "Z" < "a" in code points
      R("c", 5, T, "APPROVE", "NONE", { enabled: false }),
    ],
  };
  const r = evaluate(rs, getFrom({ x: true }));
  assert.deepEqual(r.matched, ["Z", "a", "b"]);
  assert.equal(r.decision, "HOLD");
  assert.deepEqual(r.reasons, ["CARD_TESTING", "ACCOUNT_TAKEOVER", "MULE_ACTIVITY"]);
});

test("evaluate: a matching stop rule ends evaluation; a non-matching one does nothing", () => {
  const rs = {
    default: { decision: "APPROVE", reason: "NONE" },
    rules: [
      R("r1", 1, F, "DECLINE", "ACCOUNT_TAKEOVER", { stop: true }),
      R("r2", 2, T, "APPROVE", "NONE", { stop: true }),
      R("r3", 3, T, "DECLINE", "MULE_ACTIVITY", { freeze: true }),
    ],
  };
  const r = evaluate(rs, getFrom({ x: true }));
  assert.deepEqual(r.matched, ["r2"]);
  assert.equal(r.decision, "APPROVE");
  assert.deepEqual(r.reasons, ["NONE"]);
  assert.deepEqual(r.trace.map((t) => t.id), ["r1", "r2"]);
});

test("evaluate: no match uses the default", () => {
  const rs = { default: { decision: "HOLD", reason: "DORMANT_REACTIVATION" }, rules: [R("r1", 1, F, "DECLINE", "MULE_ACTIVITY")] };
  const r = evaluate(rs, getFrom({ x: true }));
  assert.deepEqual(r.matched, []);
  assert.equal(r.decision, "HOLD");
  assert.deepEqual(r.reasons, ["DORMANT_REACTIVATION"]);
  assert.equal(r.usedDefault, true);
});

test("combine: most severe wins, reasons de-duplicated, NONE dropped unless alone", () => {
  const m = (decision, reason) => ({ then: { decision, reason } });
  assert.deepEqual(combine([m("APPROVE", "NONE"), m("HOLD", "ACCOUNT_TAKEOVER"), m("DECLINE", "ACCOUNT_TAKEOVER")], null),
    { decision: "DECLINE", reasons: ["ACCOUNT_TAKEOVER"] });
  assert.deepEqual(combine([m("APPROVE", "NONE")], null), { decision: "APPROVE", reasons: ["NONE"] });
  assert.deepEqual(combine([m("HOLD", "MULE_ACTIVITY"), m("HOLD", "CARD_TESTING")], null),
    { decision: "HOLD", reasons: ["MULE_ACTIVITY", "CARD_TESTING"] });
  assert.deepEqual(combine([], { decision: "DECLINE", reason: "NONE" }), { decision: "DECLINE", reasons: ["NONE"] });
});

test("factKeywords: enabled rules only, no event.*, first-seen order, unknown names kept", () => {
  const rs = {
    default: { decision: "APPROVE", reason: "NONE" },
    rules: [
      R("r2", 20, { all: [leaf("f.failed_logins_45m", "gte", 2), leaf("f.mins_since_sim_swap", "lte", 60)] }, "HOLD", "ACCOUNT_TAKEOVER"),
      R("r1", 10, { all: [leaf("f.mins_since_sim_swap", "lte", 60), leaf("counterparty.is_new", "eq", true),
        { any: [leaf("event.amount", "gte", 50000), leaf("f.out_count_10m", "gte", 1)] }] }, "DECLINE", "ACCOUNT_TAKEOVER", { stop: true }),
      R("r3", 30, leaf("f.tr_max_60m", "gt", 1), "HOLD", "MULE_ACTIVITY", { enabled: false }),
      R("r4", 40, { not: leaf("undefined.risk_score", "gt", 80) }, "HOLD", "MULE_ACTIVITY"),
      { id: "r5", priority: 50, enabled: false, when: null, then: null, stop: false },
    ],
  };
  assert.deepEqual(factKeywords(rs), [
    "f.mins_since_sim_swap", "counterparty.is_new", "f.out_count_10m", "f.failed_logins_45m", "undefined.risk_score",
  ]);
  assert.deepEqual(factKeywords(null), []);
});

test("trace records every leaf with its actual value", () => {
  const rs = { default: { decision: "APPROVE", reason: "NONE" }, rules: [R("r1", 1, { all: [leaf("a", "gte", 2), leaf("b", "lte", 60)] }, "HOLD", "ACCOUNT_TAKEOVER")] };
  const r = evaluate(rs, getFrom({ a: 2 }));
  assert.equal(r.matched.length, 0);
  assert.deepEqual(r.trace, [{ id: "r1", matched: false, leaves: [
    { fact: "a", op: "gte", value: 2, actual: 2, result: true },
    { fact: "b", op: "lte", value: 60, actual: null, result: false },
  ] }]);
});
