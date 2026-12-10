"use strict";

const local = require("./keywords");

const OPERATORS = new Set(["eq", "neq", "gt", "gte", "lt", "lte", "in", "not_in", "contains_any", "is_missing"]);
const DECISIONS = new Set(["APPROVE", "HOLD", "DECLINE"]);
const REASONS = new Set(["ACCOUNT_TAKEOVER", "MULE_ACTIVITY", "SOCIAL_ENGINEERING_SCAM", "CARD_TESTING", "DORMANT_REACTIVATION", "NONE"]);

function sharedKeywords() {
  try {
    const shared = require("../keywords");
    const sets = [];
    for (const value of [shared.EVENT_FIELDS, shared.BUILTINS, shared.FEATURES]) {
      if (Array.isArray(value)) sets.push(...value);
      else if (value && typeof value === "object") sets.push(...Object.keys(value));
    }
    return new Set([...local.KEYWORDS, ...sets]);
  } catch {
    return new Set(local.KEYWORDS);
  }
}

const EVENT_PATHS = new Set(local.EVENT_FIELDS);
const FACTS = sharedKeywords();

function exactKeys(obj, keys) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return false;
  const actual = Object.keys(obj).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, i) => key === expected[i]);
}

function validFact(fact) {
  if (FACTS.has(fact)) return true;
  if (fact.startsWith("undefined.")) return /^undefined\.[a-z0-9]+(?:_[a-z0-9]+)*$/.test(fact);
  return fact.startsWith("event.") && EVENT_PATHS.has(fact);
}

function validCondition(condition, depth = 1) {
  if (depth > 6 || !condition || typeof condition !== "object" || Array.isArray(condition)) return false;
  const missingLeaf = exactKeys(condition, ["fact", "op"]) && condition.op === "is_missing";
  if (exactKeys(condition, ["fact", "op", "value"]) || missingLeaf) {
    const { fact, op, value } = condition;
    if (typeof fact !== "string" || !validFact(fact) || !OPERATORS.has(op)) return false;
    if (["gt", "gte", "lt", "lte"].includes(op)) return Number.isInteger(value);
    if (["in", "not_in"].includes(op)) return Array.isArray(value);
    if (op === "contains_any") return Array.isArray(value) && value.every((item) => typeof item === "string");
    if (op === "is_missing") return true; // Its value is optional and ignored by the language.
    return value === null || ["string", "number", "boolean"].includes(typeof value);
  }
  if (exactKeys(condition, ["all"]) || exactKeys(condition, ["any"])) {
    const list = condition.all || condition.any;
    return Array.isArray(list) && list.every((child) => validCondition(child, depth + 1));
  }
  if (exactKeys(condition, ["not"])) return validCondition(condition.not, depth + 1);
  return false;
}

function validateCompiledRule(rule) {
  if (!exactKeys(rule, ["when", "then", "stop"])) return false;
  if (!validCondition(rule.when)) return false;
  if (!exactKeys(rule.then, ["decision", "reason", "freeze"])) return false;
  return DECISIONS.has(rule.then.decision)
    && REASONS.has(rule.then.reason)
    && typeof rule.then.freeze === "boolean"
    && (!rule.then.freeze || rule.then.decision === "DECLINE")
    && typeof rule.stop === "boolean";
}

module.exports = { validateCompiledRule, validCondition, validFact, OPERATORS, DECISIONS, REASONS };
