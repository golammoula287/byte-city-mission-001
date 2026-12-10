"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const K = require("../src/keywords");

// Self-test: the feature names must match the keyword table in the spec exactly.
// A typo here would make a fact silently missing everywhere a rule reads it.
function specFeatureNames() {
  const text = fs.readFileSync(path.join(__dirname, "..", "docs", "spec", "rule_language.txt"), "utf8");
  const start = text.indexOf("02 KEYWORD TABLE");
  const table = text.slice(start);
  const names = new Set();
  for (const m of table.matchAll(/^\s*(f\.[a-z0-9_]+(?:\{N\}m)?)\s/gm)) names.add(m[1]);
  const windows = {
    "f.failed_logins_{N}m": [20, 30, 45, 60],
    "f.out_count_{N}m": [10, 15, 20, 25, 30],
    "f.out_sum_{N}m": [15, 30, 60, 90],
  };
  for (const [tpl, ns] of Object.entries(windows)) {
    assert.ok(names.has(tpl), `template ${tpl} not found in spec`);
    names.delete(tpl);
    for (const n of ns) names.add(tpl.replace("{N}", String(n)));
  }
  return [...names].sort();
}

test("feature names equal the spec keyword table exactly", () => {
  const spec = specFeatureNames();
  assert.equal(spec.length, 49);
  assert.deepEqual(K.FEATURE_NAMES, spec);
});

test("event fields and built-ins match the spec", () => {
  const text = fs.readFileSync(path.join(__dirname, "..", "docs", "spec", "rule_language.txt"), "utf8");
  const table = text.slice(text.indexOf("02 KEYWORD TABLE"));
  const events = new Set([...table.matchAll(/^\s*(event\.[a-z_.]+)\s/gm)].map((m) => m[1]));
  assert.deepEqual([...K.EVENT_FIELDS].sort(), [...events].sort());
  for (const b of K.BUILTINS) assert.ok(table.includes(b), `built-in ${b} not in spec`);
  assert.equal(K.EVENT_FIELDS.length, 36);
  assert.equal(K.BUILTINS.length, 8);
});

test("undefined windows are not features", () => {
  for (const k of ["f.failed_logins_15m", "f.out_count_60m", "f.out_sum_45m", "f.out_count_45m"]) {
    assert.equal(K.FEATURES[k], undefined, k);
  }
});

test("only the six documented features include the current event", () => {
  const inc = K.FEATURE_NAMES.filter((k) => K.FEATURES[k].includeCurrent === true).sort();
  assert.deepEqual(inc, ["f.agents_90m", "f.card_max_120m", "f.cp_senders_30m", "f.out_sum_30m_inc", "f.senders_15m", "f.senders_to_cp_60m"]);
});

test("shared constants", () => {
  assert.deepEqual(K.MONEY_IN, ["SALARY_CREDIT", "REMITTANCE_IN"]);
  assert.deepEqual(K.MONEY_OUT, ["TRANSFER", "MFS_CASHOUT", "CARD_TXN", "BILL_PAY"]);
  assert.equal(K.EVENT_TYPES.length, 15);
});
