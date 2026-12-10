"use strict";

// Engine (M2): turns one valid, new, in-order event into { status, body } and updates the night.
// Spec: Problem Statement §8 (responses) and §10 (bank mechanics); docs/CONTRACTS.md §3, §4, §6, §7.
//
// Atomic commit rule: the only await is the rule compile, and it happens BEFORE any state change.
// Each handler first plans everything (decision, body, ledger operations) while only reading the
// night, then commit() applies all mutations in one synchronous block.

const ledger = require("./ledger");

const MONEY_IN = new Set(["SALARY_CREDIT", "REMITTANCE_IN"]);
const MONEY_OUT = new Set(["TRANSFER", "MFS_CASHOUT", "CARD_TXN", "BILL_PAY"]);

// Safety net only: the compiler itself resolves within its own deadline (CONTRACTS §3).
const COMPILE_SAFETY_MS = 6800;

// ---------------------------------------------------------------------------------------------
// Dependencies (M3 facts/evaluator, M4 compiler) are loaded lazily, so this module also loads and
// is testable before those modules exist. Tests inject fakes with __setDeps().
let injected = null;
let loaded = null;

function deps() {
  if (injected) return injected;
  if (!loaded) {
    const facts = require("./facts");
    const evaluator = require("./evaluator");
    const compiler = require("./compiler");
    loaded = {
      compileRuleset: compiler.compileRuleset,
      getFact: facts.getFact,
      computeFacts: facts.computeFacts,
      evaluate: evaluator.evaluate,
      factKeywords: evaluator.factKeywords,
    };
  }
  return loaded;
}

function __setDeps(d) {
  injected = d;
}

// ---------------------------------------------------------------------------------------------
// Response helpers (field names and order as in Statement §8.1).

function ack() {
  return { decision: "ACK", reason_codes: ["NONE"], matched_rules: [], actions: [] };
}

function compilationFailed() {
  return { error: "COMPILATION_FAILED" };
}

function moneyBody({ decision, reasons, matched, actions, balanceAfter, facts, explanation }) {
  return {
    decision,
    reason_codes: reasons,
    matched_rules: matched,
    actions,
    balance_after: balanceAfter,
    facts,
    explanation,
  };
}

// ---------------------------------------------------------------------------------------------
// Compile with a safety timeout. Never throws; null means "could not compile" (-> 422).

async function compileSafe(raw) {
  let timer;
  try {
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => resolve(null), COMPILE_SAFETY_MS);
    });
    const result = await Promise.race([Promise.resolve(deps().compileRuleset(raw)), timeout]);
    return result || null;
  } catch (err) {
    console.error("[engine] compile failed:", err && err.message);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------------------------
// Commit: the ONLY place that writes the night. Synchronous, no awaits.

function commit(night, event, decision, ops, extra) {
  ledger.applyOps(night, ops);
  if (extra && extra.ruleset !== undefined) {
    night.ruleset = extra.ruleset;
    night.defaultOutcome = extra.defaultOutcome;
  }
  night.decisions.set(event.seq, { type: event.type, decision, event });
  night.history.push({ seq: event.seq, type: event.type, tsMs: Date.parse(event.ts), event });
  verifyBooks(night, event.seq);
}

function verifyBooks(night, seq) {
  const problems = ledger.checkInvariant(night);
  if (problems.length === 0) return;
  const msg = `[engine] ledger invariant broken after seq ${seq}: ${problems.join("; ")}`;
  if (process.env.NODE_ENV === "test") throw new Error(msg);
  console.warn(msg);
}

// ---------------------------------------------------------------------------------------------
// SESSION_START

async function startNight(event) {
  const config = event.config;
  const compiled = await compileSafe(config.rules);

  const night = {
    sessionId: event.session_id,
    config,
    ...ledger.createLedger(config),
    ruleset: null,
    defaultOutcome: config.rules.default,
    history: [],
    decisions: new Map(),
  };
  // A failed compile still creates the night with its accounts but no rules (Rule Language §1.8).
  commit(night, event, "ACK", [], { ruleset: compiled, defaultOutcome: config.rules.default });
  if (!compiled) return { night, status: 422, body: compilationFailed() };
  return { night, status: 200, body: ack() };
}

// ---------------------------------------------------------------------------------------------
// Every later event, strictly in seq order, once per seq.

async function processEvent(night, event) {
  const type = event.type;

  if (type === "RULES_UPDATE") {
    const compiled = await compileSafe(event.rules);
    if (!compiled) {
      // The previous ruleset AND its default stay in force.
      commit(night, event, "ACK", []);
      return { status: 422, body: compilationFailed() };
    }
    commit(night, event, "ACK", [], { ruleset: compiled, defaultOutcome: event.rules.default });
    return { status: 200, body: ack() };
  }

  if (type === "ANALYST_VERDICT") return handleVerdict(night, event);
  if (MONEY_IN.has(type)) return handleMoneyIn(night, event);
  if (MONEY_OUT.has(type)) return handleMoneyOut(night, event);

  // SESSION_END, LOGIN, SIM_SWAP, DEVICE_CHANGE, PASSWORD_RESET, BENEFICIARY_ADD (and anything else).
  commit(night, event, "ACK", []);
  return { status: 200, body: ack() };
}

// ---------------------------------------------------------------------------------------------
// ANALYST_VERDICT (Statement §10.4)

function handleVerdict(night, event) {
  const ops = [];
  const ref = night.decisions.get(event.ref_seq);
  if (ref && ref.decision === "HOLD" && ledger.isOpenHold(night, event.ref_seq)) {
    ops.push({ kind: event.verdict === "FRAUD" ? "release" : "capture", seq: event.ref_seq });
  }
  // A FRAUD verdict on a processed TRANSFER confirms its payee, whatever we decided about it.
  if (ref && event.verdict === "FRAUD" && ref.type === "TRANSFER") {
    ops.push({ kind: "confirmFraud", payee: ref.event.counterparty.account_id });
  }
  commit(night, event, "ACK", ops);
  return { status: 200, body: ack() };
}

// ---------------------------------------------------------------------------------------------
// Step 1: money coming in.

function handleMoneyIn(night, event) {
  const ops = [{ kind: "credit", account: event.account_id, amount: event.amount }];
  const explanation = `APPROVE: credited ${event.amount} to ${event.account_id} (money in, no rules).`;
  const body = moneyBody({
    decision: "APPROVE",
    reasons: ["NONE"],
    matched: [],
    actions: [],
    balanceAfter: null,
    facts: {},
    explanation,
  });
  commit(night, event, "APPROVE", ops);
  body.balance_after = ledger.available(night, event.account_id);
  return { status: 200, body };
}

// ---------------------------------------------------------------------------------------------
// Steps 2-7: money going out.

function handleMoneyOut(night, event) {
  const acct = event.account_id;
  const amount = event.amount;
  const before = ledger.available(night, acct);

  // Step 2: frozen account.
  if (night.frozen.has(acct)) {
    return declineBySystem(night, event, "ACCOUNT_FROZEN", `DECLINE: account ${acct} is frozen (ACCOUNT_FROZEN).`);
  }
  // Step 3: funds.
  if (before < amount) {
    return declineBySystem(
      night,
      event,
      "INSUFFICIENT_FUNDS",
      `DECLINE: available balance ${before} is lower than the amount ${amount} (INSUFFICIENT_FUNDS).`
    );
  }

  // Step 4: rule engine. Facts are computed before any money effect and before this event is in history.
  const outcome = runRules(night, event);
  let decision = outcome.decision;
  let reasons = outcome.reasons;
  const matched = outcome.matched;

  // Step 5: hold capacity (per Dhaka clock hour of the event; never refunded within the hour).
  const hour = ledger.hourKey(event.ts);
  const capacity = night.config.hold_capacity_per_hour;
  let capacityExceeded = false;
  if (decision === "HOLD" && ledger.holdsUsedIn(night, hour) >= capacity) {
    decision = "APPROVE";
    reasons = ["HOLD_CAPACITY_EXCEEDED"];
    capacityExceeded = true;
  }

  // Step 6: freeze.
  const freeze =
    decision === "DECLINE" &&
    outcome.matchedRules.some((r) => r && r.then && r.then.decision === "DECLINE" && r.then.freeze === true);
  const actions = freeze ? [{ type: "FREEZE", account_id: acct }] : [];

  // Step 7: money effect.
  const internalTo =
    event.type === "TRANSFER" && event.rail === "INTERNAL" && event.counterparty ? event.counterparty.account_id : null;
  const ops = [];
  if (decision === "APPROVE") {
    ops.push({ kind: "debit", account: acct, amount });
    if (internalTo) ops.push({ kind: "credit", account: internalTo, amount });
  } else if (decision === "HOLD") {
    ops.push({ kind: "hold", seq: event.seq, account: acct, amount, toAccount: internalTo, hour });
  }
  if (freeze) ops.push({ kind: "freeze", account: acct });

  const explanation = explain({
    decision,
    reasons,
    matched,
    outcome,
    capacityExceeded,
    capacity,
    freeze,
    facts: outcome.facts,
  });
  const body = moneyBody({ decision, reasons, matched, actions, balanceAfter: null, facts: outcome.facts, explanation });
  commit(night, event, decision, ops);
  body.balance_after = ledger.available(night, acct); // read back from the ledger: one source of truth
  return { status: 200, body };
}

function declineBySystem(night, event, code, explanation) {
  const body = moneyBody({
    decision: "DECLINE",
    reasons: [code],
    matched: [],
    actions: [],
    balanceAfter: ledger.available(night, event.account_id),
    facts: {},
    explanation,
  });
  commit(night, event, "DECLINE", []);
  return { status: 200, body };
}

// Evaluates the live ruleset. Read-only on the night.
function runRules(night, event) {
  const ruleset = night.ruleset;
  if (!ruleset) {
    // Failed SESSION_START compile: no rules, every event that reaches the engine gets the default.
    const d = night.defaultOutcome;
    return { decision: d.decision, reasons: [d.reason], matched: [], matchedRules: [], facts: {}, trace: [], usedDefault: true };
  }
  const d = deps();
  const get = (keyword) => d.getFact(night, event, keyword);
  const keywords = d.factKeywords(ruleset);
  const facts = d.computeFacts(night, event, keywords);
  const r = d.evaluate(ruleset, get);
  return {
    decision: r.decision,
    reasons: r.reasons,
    matched: r.matched || [],
    matchedRules: r.matchedRules || [],
    facts: facts || {},
    trace: r.trace || [],
    usedDefault: Boolean(r.usedDefault),
  };
}

// ---------------------------------------------------------------------------------------------
// Explanation (required on money events, not graded; must be faithful). Built from the evaluator trace.

function fmt(v) {
  if (v === undefined || v === null) return "null";
  if (typeof v === "string") return JSON.stringify(v);
  if (Array.isArray(v)) return JSON.stringify(v);
  return String(v);
}

const OP_TEXT = {
  eq: "=",
  neq: "!=",
  gt: ">",
  gte: ">=",
  lt: "<",
  lte: "<=",
  in: "in",
  not_in: "not in",
  contains_any: "contains any of",
  is_missing: "is missing",
};

function describeRule(traceEntry) {
  if (!traceEntry || !Array.isArray(traceEntry.leaves) || traceEntry.leaves.length === 0) return "";
  const parts = traceEntry.leaves.map((l) => {
    const op = OP_TEXT[l.op] || l.op;
    const rhs = l.op === "is_missing" ? "" : ` ${fmt(l.value)}`;
    return `${l.fact}=${fmt(l.actual)} ${op}${rhs} ${l.result ? "true" : "false"}`;
  });
  return ` [${parts.join(", ")}]`;
}

function explain({ decision, reasons, matched, outcome, capacityExceeded, capacity, freeze, facts }) {
  const factText = Object.keys(facts || {}).length
    ? `; facts: ${Object.entries(facts)
        .map(([k, v]) => `${k}=${fmt(v)}`)
        .join(", ")}`
    : "";

  if (outcome.usedDefault || matched.length === 0) {
    const d = `no rule matched; default ${outcome.decision} (${(outcome.reasons || []).join(", ")})`;
    if (capacityExceeded) {
      return `APPROVE: ${d}, but this hour's analyst capacity (${capacity}) is used up (HOLD_CAPACITY_EXCEEDED)${factText}.`;
    }
    return `${decision}: ${d}${factText}.`;
  }

  const byId = new Map((outcome.trace || []).map((t) => [t.id, t]));
  const ruleText = matched.map((id) => `${id}${describeRule(byId.get(id))}`).join("; ");
  if (capacityExceeded) {
    return `APPROVE: rules said HOLD by ${ruleText} (${outcome.reasons.join(", ")}), but this hour's analyst capacity (${capacity}) is used up (HOLD_CAPACITY_EXCEEDED)${factText}.`;
  }
  const frozeText = freeze ? "; account frozen" : "";
  return `${decision} by ${ruleText} (${reasons.join(", ")})${frozeText}${factText}.`;
}

// ---------------------------------------------------------------------------------------------
// Read-only snapshot for the local /debug route (A6). Never used by /decide.

function snapshot(night) {
  if (!night) return null;
  const mapToObj = (m) => Object.fromEntries([...m.entries()].map(([k, v]) => [String(k), v]));
  return {
    sessionId: night.sessionId,
    balances: mapToObj(night.balance),
    counters: mapToObj(night.counters),
    frozen: [...night.frozen],
    holds: mapToObj(night.holds),
    holdsUsed: mapToObj(night.holdsUsed),
    confirmedFraud: [...night.confirmedFraud],
    ruleset: night.ruleset,
    defaultOutcome: night.defaultOutcome,
    history: night.history.map((h) => ({ seq: h.seq, type: h.type, ts: h.event.ts })),
    decisions: mapToObj(new Map([...night.decisions].map(([k, v]) => [k, { type: v.type, decision: v.decision }]))),
  };
}

module.exports = {
  startNight,
  processEvent,
  snapshot,
  explain,
  __setDeps,
};
