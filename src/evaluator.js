"use strict";

// Rule evaluation (Rule Language §1.2-§1.4). Pure functions: nothing here reads or writes night state.
// Every condition is exactly true or false and nothing ever throws.

const own = (o, k) => o !== null && typeof o === "object" && Object.hasOwn(o, k);

function isScalar(v) {
  return typeof v === "string" || typeof v === "number" || typeof v === "boolean";
}

// Strict equality: same JSON type and same value. Booleans are not numbers; "7000" is not 7000.
function sameScalar(a, b) {
  return isScalar(a) && isScalar(b) && typeof a === typeof b && a === b;
}

function norm(s) {
  return s.normalize("NFC").toLowerCase();
}

// One leaf {fact, op, value}. A missing (undefined/null) fact or a type mismatch is false for every op except is_missing.
function evalLeaf(leaf, get) {
  const op = leaf.op;
  const value = leaf.value;
  let v = get(leaf.fact);
  if (v === null) v = undefined;
  if (op === "is_missing") return v === undefined;
  if (v === undefined) return false;
  switch (op) {
    case "eq":
      return sameScalar(v, value);
    case "neq":
      return isScalar(v) && isScalar(value) && typeof v === typeof value && v !== value;
    case "gt":
      return typeof v === "number" && typeof value === "number" && v > value;
    case "gte":
      return typeof v === "number" && typeof value === "number" && v >= value;
    case "lt":
      return typeof v === "number" && typeof value === "number" && v < value;
    case "lte":
      return typeof v === "number" && typeof value === "number" && v <= value;
    case "in":
      return Array.isArray(value) && isScalar(v) && value.some((e) => sameScalar(e, v));
    case "not_in":
      return Array.isArray(value) && isScalar(v) && !value.some((e) => sameScalar(e, v));
    case "contains_any": {
      if (typeof v !== "string" || !Array.isArray(value)) return false;
      const hay = norm(v);
      return value.some((e) => typeof e === "string" && hay.includes(norm(e)));
    }
    default:
      return false;
  }
}

// Evaluates a condition tree. If `leaves` is an array, every leaf is evaluated (no short-circuit, same result because
// evaluation has no side effects) and recorded for the trace.
function evalNode(cond, get, leaves) {
  if (cond === null || typeof cond !== "object" || Array.isArray(cond)) return false;
  if (own(cond, "all")) {
    if (!Array.isArray(cond.all)) return false;
    const results = cond.all.map((c) => evalNode(c, get, leaves));
    return results.every(Boolean);
  }
  if (own(cond, "any")) {
    if (!Array.isArray(cond.any)) return false;
    const results = cond.any.map((c) => evalNode(c, get, leaves));
    return results.some(Boolean);
  }
  if (own(cond, "not")) {
    return !evalNode(cond.not, get, leaves);
  }
  if (own(cond, "fact") && own(cond, "op")) {
    let result = false;
    let actual;
    try {
      actual = get(cond.fact);
      result = evalLeaf(cond, () => actual);
    } catch {
      result = false;
    }
    if (leaves) {
      leaves.push({ fact: cond.fact, op: cond.op, value: cond.value, actual: actual === undefined ? null : actual, result });
    }
    return result;
  }
  return false;
}

function evalCondition(cond, get) {
  try {
    return evalNode(cond, get, null) === true;
  } catch {
    return false;
  }
}

// Priority ascending, then id by plain code-unit comparison (not localeCompare).
function sortRules(rules) {
  return [...rules].sort((a, b) => {
    const pa = Number(a.priority);
    const pb = Number(b.priority);
    if (pa !== pb) return pa < pb ? -1 : 1;
    const ia = String(a.id);
    const ib = String(b.id);
    return ia < ib ? -1 : ia > ib ? 1 : 0;
  });
}

function isLive(rule) {
  return rule && rule.enabled !== false && rule.when !== null && typeof rule.when === "object";
}

const SEVERITY = { APPROVE: 1, HOLD: 2, DECLINE: 3 };

// THE ONE PLACE for the multi-match policy (docs/ANALYSIS.md §7, D1 and D2). Change only here.
// D1: no match -> the default decision; otherwise the most severe matched decision, DECLINE > HOLD > APPROVE.
// D2: no match -> [default.reason]; otherwise the matched rules' reasons in evaluation order, each code once,
//     with NONE dropped unless it is the only reason.
function combine(matchedRules, defaultOutcome) {
  const def = defaultOutcome || { decision: "APPROVE", reason: "NONE" };
  if (!matchedRules || matchedRules.length === 0) {
    return { decision: def.decision, reasons: [def.reason] };
  }
  let decision = null;
  const reasons = [];
  for (const rule of matchedRules) {
    const d = rule.then && rule.then.decision;
    if (SEVERITY[d] && (decision === null || SEVERITY[d] > SEVERITY[decision])) decision = d;
    const r = rule.then && rule.then.reason;
    if (typeof r === "string" && !reasons.includes(r)) reasons.push(r);
  }
  const real = reasons.filter((r) => r !== "NONE");
  return { decision: decision || def.decision, reasons: real.length ? real : ["NONE"] };
}

// Walks the live ruleset in order. A matching stop rule ends evaluation. Facts are memoized per call.
function evaluate(ruleset, get) {
  const cache = new Map();
  const cachedGet = (k) => {
    if (!cache.has(k)) {
      let v;
      try {
        v = get(k);
      } catch {
        v = undefined;
      }
      cache.set(k, v);
    }
    return cache.get(k);
  };
  const matched = [];
  const matchedRules = [];
  const trace = [];
  const rules = ruleset && Array.isArray(ruleset.rules) ? sortRules(ruleset.rules) : [];
  for (const rule of rules) {
    if (!isLive(rule)) continue;
    const leaves = [];
    let ok = false;
    try {
      ok = evalNode(rule.when, cachedGet, leaves) === true;
    } catch {
      ok = false;
    }
    trace.push({ id: rule.id, matched: ok, leaves });
    if (ok) {
      matched.push(rule.id);
      matchedRules.push(rule);
      if (rule.stop === true) break;
    }
  }
  const { decision, reasons } = combine(matchedRules, ruleset && ruleset.default);
  return { matched, matchedRules, decision, reasons, usedDefault: matchedRules.length === 0, trace };
}

// Every fact keyword read by an ENABLED rule (matched or not, reached or not), excluding event.* fields,
// de-duplicated in first-seen order. Unknown names are kept; they come out as null.
function factKeywords(ruleset) {
  const out = [];
  const seen = new Set();
  const walk = (cond) => {
    if (cond === null || typeof cond !== "object" || Array.isArray(cond)) return;
    if (own(cond, "all") && Array.isArray(cond.all)) return cond.all.forEach(walk);
    if (own(cond, "any") && Array.isArray(cond.any)) return cond.any.forEach(walk);
    if (own(cond, "not")) return walk(cond.not);
    if (own(cond, "fact") && typeof cond.fact === "string" && !cond.fact.startsWith("event.") && !seen.has(cond.fact)) {
      seen.add(cond.fact);
      out.push(cond.fact);
    }
  };
  const rules = ruleset && Array.isArray(ruleset.rules) ? sortRules(ruleset.rules) : [];
  for (const rule of rules) if (isLive(rule)) walk(rule.when);
  return out;
}

module.exports = { evalCondition, evaluate, combine, factKeywords, sortRules };
