"use strict";

// Engine + ledger tests with FAKE compiler/facts/evaluator, so M2 is tested on its own.
// Expected values come from the spec (Statement §10) and docs/spec/night0.json, never from our code.

process.env.NODE_ENV = "test"; // ledger invariant violations throw

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const engine = require("../src/engine");

// ---------- fakes ---------------------------------------------------------------------------

// Compiled rulesets the fake compiler "returns", keyed by ruleset version. Missing version -> null (422).
const R1 = {
  version: "R-1",
  default: { decision: "APPROVE", reason: "NONE" },
  rules: [
    {
      id: "R-ATO-02",
      priority: 10,
      enabled: true,
      when: {
        all: [
          { fact: "f.mins_since_sim_swap", op: "lte", value: 60 },
          { fact: "counterparty.is_new", op: "eq", value: true },
          { any: [{ fact: "event.amount", op: "gte", value: 50000 }, { fact: "f.out_count_10m", op: "gte", value: 1 }] },
        ],
      },
      then: { decision: "DECLINE", reason: "ACCOUNT_TAKEOVER", freeze: true },
      stop: true,
    },
  ],
};
const R2 = {
  ...R1,
  version: "R-2",
  rules: [
    R1.rules[0],
    {
      id: "R-ATO-03",
      priority: 20,
      enabled: true,
      when: {
        all: [
          { fact: "f.failed_logins_45m", op: "gte", value: 2 },
          { fact: "f.mins_since_sim_swap", op: "lte", value: 60 },
        ],
      },
      then: { decision: "HOLD", reason: "ACCOUNT_TAKEOVER", freeze: false },
      stop: false,
    },
  ],
};
const RD = { version: "RD", default: { decision: "DECLINE", reason: "MULE_ACTIVITY" }, rules: [] };
const RH = { version: "RH", default: { decision: "HOLD", reason: "NONE" }, rules: [] };
const COMPILED = { "R-1": R1, "R-2": R2, RD, RH };

function rule(id, decision, reason, freeze = false) {
  return { id, priority: 10, enabled: true, when: { all: [] }, then: { decision, reason, freeze }, stop: false };
}

// script[seq] = { decision, reasons, matchedRules, facts, trace, throws }
function useFakes(script = {}) {
  engine.__setDeps({
    compileRuleset: async (raw) => COMPILED[raw.version] || null,
    getFact: (night, event, k) => (k === "__seq" ? event.seq : undefined),
    computeFacts: (night, event) => (script[event.seq] && script[event.seq].facts) || {},
    factKeywords: () => [],
    evaluate: (ruleset, get) => {
      const s = script[get("__seq")];
      if (s && s.throws) throw new Error("evaluator exploded");
      if (!s) {
        return {
          decision: ruleset.default.decision,
          reasons: [ruleset.default.reason],
          matched: [],
          matchedRules: [],
          trace: [],
          usedDefault: true,
        };
      }
      return {
        decision: s.decision,
        reasons: s.reasons,
        matched: s.matchedRules.map((r) => r.id),
        matchedRules: s.matchedRules,
        trace: s.trace || [],
        usedDefault: false,
      };
    },
  });
}

// ---------- event builders ------------------------------------------------------------------

const CUST = {
  id: "C-1",
  segment: "SALARIED",
  age_band: "26-35",
  account_age_days: 400,
  last_active_days: 1,
  avg_monthly_out: 30000,
  home_geo: "Dhaka",
};
const ts = (hhmm, date = "2026-12-10") => `${date}T${hhmm}:00+06:00`;
const env = (seq, type, t) => ({ session_id: "S-T", seq, type, ts: t, received_at: t });

function startEvent({ accounts = [["A-1", 10000], ["A-2", 0]], cap = 5, version = "R-1", def } = {}) {
  return {
    ...env(1, "SESSION_START", ts("22:00")),
    config: {
      night_start: ts("22:00"),
      night_end: ts("04:00", "2026-12-11"),
      hold_capacity_per_hour: cap,
      gap_timeout_ms: 1500,
      accounts: accounts.map(([account_id, balance], i) => ({ account_id, customer_id: `C-${i + 1}`, balance })),
      rules: { version, default: def || (COMPILED[version] || R1).default, rules: [] },
    },
  };
}

function transfer(seq, t, amount, { account = "A-1", rail = "NPSB", to = "X-9" } = {}) {
  return {
    ...env(seq, "TRANSFER", t),
    customer: CUST,
    account_id: account,
    amount,
    rail,
    device_id: "D-1",
    geo: "Dhaka",
    counterparty: { account_id: to, bank: "Other Bank", name: "Payee", first_seen: null },
    memo: null,
  };
}
const salary = (seq, t, amount, account = "A-1") => ({ ...env(seq, "SALARY_CREDIT", t), customer: CUST, account_id: account, amount, source: "Employer" });
const verdict = (seq, t, ref_seq, v) => ({ ...env(seq, "ANALYST_VERDICT", t), ref_seq, verdict: v });

async function newNight(opts, script) {
  useFakes(script);
  const r = await engine.startNight(startEvent(opts));
  return r.night;
}

const strip = (body) => {
  const { explanation, ...rest } = body;
  return rest;
};

// ---------- tests ---------------------------------------------------------------------------

test("Night 0: every delivery matches the expected status and body (explanation excluded)", async () => {
  const night0 = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "docs", "spec", "night0.json"), "utf8"));
  const expected6 = night0.deliveries.find((d) => d.event.seq === 6).body;
  useFakes({
    6: {
      decision: "HOLD",
      reasons: ["ACCOUNT_TAKEOVER"],
      matchedRules: [R2.rules[1]],
      facts: expected6.facts,
    },
  });
  const bySeq = [...night0.deliveries].sort((a, b) => a.event.seq - b.event.seq);
  let night;
  for (const d of bySeq) {
    const r = d.event.type === "SESSION_START" ? await engine.startNight(d.event) : await engine.processEvent(night, d.event);
    if (r.night) night = r.night;
    assert.equal(r.status, d.status, `seq ${d.event.seq} status`);
    assert.deepEqual(strip(r.body), strip(d.body), `seq ${d.event.seq} body`);
    if (d.body.explanation) assert.equal(typeof r.body.explanation, "string");
  }
  assert.equal(night.balance.get("A-113"), 65000);
  assert.equal(night.holds.get(6).state, "OPEN");
});

test("non-money events get the plain ACK", async () => {
  const night = await newNight();
  const login = { ...env(2, "LOGIN", ts("22:10")), customer: CUST, device_id: "D-1", geo: "Dhaka", success: false };
  const r = await engine.processEvent(night, login);
  assert.deepEqual(r, { status: 200, body: { decision: "ACK", reason_codes: ["NONE"], matched_rules: [], actions: [] } });
  assert.equal(night.history.length, 2);
});

test("insufficient funds declines with no rules and no money effect", async () => {
  const night = await newNight({ accounts: [["A-1", 1000]] });
  const r = await engine.processEvent(night, transfer(2, ts("22:10"), 1500));
  assert.deepEqual(strip(r.body), {
    decision: "DECLINE",
    reason_codes: ["INSUFFICIENT_FUNDS"],
    matched_rules: [],
    actions: [],
    balance_after: 1000,
    facts: {},
  });
});

test("approve debits the amount; balance_after is the available balance", async () => {
  const night = await newNight();
  const r = await engine.processEvent(night, transfer(2, ts("22:10"), 2500));
  assert.equal(r.body.decision, "APPROVE");
  assert.deepEqual(r.body.reason_codes, ["NONE"]);
  assert.equal(r.body.balance_after, 7500);
});

test("freeze: DECLINE rule with freeze -> FREEZE action, later money out declined, money in still credited", async () => {
  const night = await newNight({}, { 2: { decision: "DECLINE", reasons: ["ACCOUNT_TAKEOVER"], matchedRules: [rule("R-F", "DECLINE", "ACCOUNT_TAKEOVER", true)] } });
  const r2 = await engine.processEvent(night, transfer(2, ts("22:10"), 1000));
  assert.deepEqual(r2.body.actions, [{ type: "FREEZE", account_id: "A-1" }]);
  assert.equal(r2.body.balance_after, 10000);
  const r3 = await engine.processEvent(night, transfer(3, ts("22:11"), 100));
  assert.deepEqual(strip(r3.body), {
    decision: "DECLINE",
    reason_codes: ["ACCOUNT_FROZEN"],
    matched_rules: [],
    actions: [],
    balance_after: 10000,
    facts: {},
  });
  const r4 = await engine.processEvent(night, salary(4, ts("22:12"), 500));
  assert.deepEqual(strip(r4.body), {
    decision: "APPROVE",
    reason_codes: ["NONE"],
    matched_rules: [],
    actions: [],
    balance_after: 10500,
    facts: {},
  });
});

test("DECLINE without freeze flag does not freeze", async () => {
  const night = await newNight({}, { 2: { decision: "DECLINE", reasons: ["MULE_ACTIVITY"], matchedRules: [rule("R-D", "DECLINE", "MULE_ACTIVITY", false)] } });
  const r = await engine.processEvent(night, transfer(2, ts("22:10"), 1000));
  assert.deepEqual(r.body.actions, []);
  assert.equal(night.frozen.has("A-1"), false);
});

test("hold capacity: used up in the hour -> APPROVE HOLD_CAPACITY_EXCEEDED; next hour and next date are fresh", async () => {
  const hold = (id) => ({ decision: "HOLD", reasons: ["ACCOUNT_TAKEOVER"], matchedRules: [rule(id, "HOLD", "ACCOUNT_TAKEOVER")] });
  const night = await newNight({ cap: 1 }, { 2: hold("R-H"), 3: hold("R-H"), 4: hold("R-H"), 5: hold("R-H"), 6: hold("R-H") });
  const r2 = await engine.processEvent(night, transfer(2, ts("22:10"), 1000));
  assert.equal(r2.body.decision, "HOLD");
  assert.equal(r2.body.balance_after, 9000);
  const r3 = await engine.processEvent(night, transfer(3, ts("22:50"), 1000));
  assert.equal(r3.body.decision, "APPROVE");
  assert.deepEqual(r3.body.reason_codes, ["HOLD_CAPACITY_EXCEEDED"]);
  assert.deepEqual(r3.body.matched_rules, ["R-H"]); // unchanged by step 5
  assert.equal(r3.body.balance_after, 8000); // approved -> debited
  const r4 = await engine.processEvent(night, transfer(4, ts("23:05"), 1000));
  assert.equal(r4.body.decision, "HOLD");
  const r5 = await engine.processEvent(night, transfer(5, ts("23:59"), 1000));
  assert.equal(r5.body.decision, "APPROVE"); // 23:xx used up
  const r6 = await engine.processEvent(night, transfer(6, ts("00:01", "2026-12-11"), 1000));
  assert.equal(r6.body.decision, "HOLD"); // new date, new hour
});

test("capacity is never refunded within the hour, even after a verdict resolves the hold", async () => {
  const hold = { decision: "HOLD", reasons: ["NONE"], matchedRules: [rule("R-H", "HOLD", "NONE")] };
  const night = await newNight({ cap: 1 }, { 2: hold, 4: hold });
  await engine.processEvent(night, transfer(2, ts("22:10"), 1000));
  await engine.processEvent(night, verdict(3, ts("22:20"), 2, "FRAUD"));
  const r4 = await engine.processEvent(night, transfer(4, ts("22:30"), 1000));
  assert.deepEqual(r4.body.reason_codes, ["HOLD_CAPACITY_EXCEEDED"]);
});

test("FRAUD releases an open hold exactly once; later verdicts change nothing", async () => {
  const night = await newNight({}, { 2: { decision: "HOLD", reasons: ["ACCOUNT_TAKEOVER"], matchedRules: [rule("R-H", "HOLD", "ACCOUNT_TAKEOVER")] } });
  await engine.processEvent(night, transfer(2, ts("22:10"), 1000));
  assert.equal(night.balance.get("A-1"), 9000);
  const r3 = await engine.processEvent(night, verdict(3, ts("22:20"), 2, "FRAUD"));
  assert.equal(r3.body.decision, "ACK");
  assert.equal(night.balance.get("A-1"), 10000);
  assert.equal(night.holds.get(2).state, "RELEASED");
  await engine.processEvent(night, verdict(4, ts("22:21"), 2, "FRAUD"));
  await engine.processEvent(night, verdict(5, ts("22:22"), 2, "LEGIT"));
  assert.equal(night.balance.get("A-1"), 10000);
  assert.equal(night.holds.get(2).state, "RELEASED");
});

test("LEGIT captures a held INTERNAL transfer and only then credits the receiver", async () => {
  const night = await newNight({}, { 2: { decision: "HOLD", reasons: ["MULE_ACTIVITY"], matchedRules: [rule("R-H", "HOLD", "MULE_ACTIVITY")] } });
  const r2 = await engine.processEvent(night, transfer(2, ts("22:10"), 1000, { rail: "INTERNAL", to: "A-2" }));
  assert.equal(r2.body.balance_after, 9000);
  assert.equal(night.balance.get("A-2"), 0);
  await engine.processEvent(night, verdict(3, ts("22:20"), 2, "LEGIT"));
  assert.equal(night.balance.get("A-1"), 9000);
  assert.equal(night.balance.get("A-2"), 1000);
  assert.equal(night.holds.get(2).state, "CAPTURED");
  await engine.processEvent(night, verdict(4, ts("22:21"), 2, "LEGIT"));
  assert.equal(night.balance.get("A-2"), 1000); // no second credit
});

test("approved INTERNAL transfer credits the receiver immediately, even a frozen one", async () => {
  const night = await newNight();
  night.frozen.add("A-2"); // setup only: receiver frozen
  await engine.processEvent(night, transfer(2, ts("22:10"), 1500, { rail: "INTERNAL", to: "A-2" }));
  assert.equal(night.balance.get("A-1"), 8500);
  assert.equal(night.balance.get("A-2"), 1500);
});

test("verdict on a non-HOLD has no money effect; FRAUD on a TRANSFER confirms its payee", async () => {
  const night = await newNight();
  await engine.processEvent(night, transfer(2, ts("22:10"), 1000, { to: "X-771" }));
  await engine.processEvent(night, verdict(3, ts("22:20"), 2, "FRAUD"));
  assert.equal(night.balance.get("A-1"), 9000);
  assert.equal(night.confirmedFraud.has("X-771"), true);
});

test("verdict for a seq never processed (lost or future) does nothing", async () => {
  const night = await newNight();
  await engine.processEvent(night, verdict(2, ts("22:20"), 9, "FRAUD"));
  assert.equal(night.confirmedFraud.size, 0);
  assert.equal(night.balance.get("A-1"), 10000);
});

test("failed SESSION_START compile -> 422, night exists, events get the default", async () => {
  useFakes();
  const r = await engine.startNight(startEvent({ version: "BROKEN", def: { decision: "APPROVE", reason: "NONE" } }));
  assert.equal(r.status, 422);
  assert.deepEqual(r.body, { error: "COMPILATION_FAILED" });
  assert.equal(r.night.ruleset, null);
  const t = await engine.processEvent(r.night, transfer(2, ts("22:10"), 1000));
  assert.equal(t.body.decision, "APPROVE");
  assert.deepEqual(t.body.reason_codes, ["NONE"]);
  assert.deepEqual(t.body.facts, {});
  assert.equal(t.body.balance_after, 9000);
});

test("failed RULES_UPDATE -> 422 and the previous ruleset and default stay in force", async () => {
  const night = await newNight({ version: "R-1" });
  const upd = { ...env(2, "RULES_UPDATE", ts("22:05")), rules: { version: "BROKEN", default: { decision: "DECLINE", reason: "NONE" }, rules: [] } };
  const r = await engine.processEvent(night, upd);
  assert.equal(r.status, 422);
  assert.equal(night.ruleset, R1);
  assert.deepEqual(night.defaultOutcome, R1.default);
  const ok = { ...env(3, "RULES_UPDATE", ts("22:06")), rules: { version: "R-2", default: R2.default, rules: [] } };
  const r3 = await engine.processEvent(night, ok);
  assert.equal(r3.status, 200);
  assert.equal(night.ruleset, R2);
});

test("default DECLINE with no matched rule: DECLINE with the default reason, no freeze", async () => {
  const night = await newNight({ version: "RD" });
  const r = await engine.processEvent(night, transfer(2, ts("22:10"), 1000));
  assert.equal(r.body.decision, "DECLINE");
  assert.deepEqual(r.body.reason_codes, ["MULE_ACTIVITY"]);
  assert.deepEqual(r.body.actions, []);
  assert.equal(r.body.balance_after, 10000);
});

test("default HOLD still uses capacity (step 5)", async () => {
  const night = await newNight({ version: "RH", cap: 1 });
  const r2 = await engine.processEvent(night, transfer(2, ts("22:10"), 1000));
  assert.equal(r2.body.decision, "HOLD");
  const r3 = await engine.processEvent(night, transfer(3, ts("22:20"), 1000));
  assert.equal(r3.body.decision, "APPROVE");
  assert.deepEqual(r3.body.reason_codes, ["HOLD_CAPACITY_EXCEEDED"]);
});

test("an exception during evaluation leaves the night untouched (atomic commit)", async () => {
  const night = await newNight({}, { 2: { throws: true } });
  const historyLen = night.history.length;
  await assert.rejects(engine.processEvent(night, transfer(2, ts("22:10"), 1000)));
  assert.equal(night.balance.get("A-1"), 10000);
  assert.equal(night.history.length, historyLen);
  assert.equal(night.decisions.has(2), false);
});

test("history holds every valid processed event, including declined ones, in seq order", async () => {
  const night = await newNight({ accounts: [["A-1", 100]] });
  await engine.processEvent(night, transfer(2, ts("22:10"), 1000)); // insufficient funds
  await engine.processEvent(night, salary(3, ts("22:11"), 50));
  assert.deepEqual(night.history.map((h) => h.seq), [1, 2, 3]);
  assert.equal(night.decisions.get(2).decision, "DECLINE");
});

test("snapshot is plain JSON", async () => {
  const night = await newNight();
  await engine.processEvent(night, transfer(2, ts("22:10"), 1000));
  const snap = engine.snapshot(night);
  assert.doesNotThrow(() => JSON.stringify(snap));
  assert.equal(snap.balances["A-1"], 9000);
});

// Hand-made nights (test/nights/*.json): the fake evaluator returns only what the RULES decided
// (taken from the expected body). Everything else (balances, holds, capacity, freeze, frozen
// accounts, insufficient funds, verdicts) the engine must compute itself and match the hand calculation.
for (const file of fs.readdirSync(path.join(__dirname, "nights")).filter((f) => f.endsWith(".json"))) {
  test(`hand-made night ${file}: engine ledger agrees with the hand calculation`, async () => {
    const doc = JSON.parse(fs.readFileSync(path.join(__dirname, "nights", file), "utf8"));
    const SYSTEM = new Set(["ACCOUNT_FROZEN", "INSUFFICIENT_FUNDS"]);
    const script = {};
    for (const d of doc.deliveries) {
      const b = d.body;
      if (!Array.isArray(b.matched_rules) || b.decision === "ACK" || SYSTEM.has(b.reason_codes[0])) continue;
      const capacity = b.reason_codes[0] === "HOLD_CAPACITY_EXCEEDED";
      const ruleDecision = capacity ? "HOLD" : b.decision;
      script[d.event.seq] = {
        decision: ruleDecision,
        reasons: capacity ? ["ACCOUNT_TAKEOVER"] : b.reason_codes,
        matchedRules: b.matched_rules.map((id) => ({ id, then: { decision: ruleDecision, freeze: b.actions.length > 0 } })),
        facts: b.facts,
      };
    }
    engine.__setDeps({ ...currentFakes(script), compileRuleset: async (raw) => ({ version: raw.version, default: raw.default, rules: [] }) });
    let night;
    const seen = new Set();
    for (const d of doc.deliveries) {
      if (seen.has(d.event.seq)) continue; // duplicates are the sequencer's job (M1)
      seen.add(d.event.seq);
      const r = d.event.type === "SESSION_START" ? await engine.startNight(d.event) : await engine.processEvent(night, d.event);
      if (r.night) night = r.night;
      assert.equal(r.status, d.status, `${file} seq ${d.event.seq} status`);
      assert.deepEqual(strip(r.body), strip(d.body), `${file} seq ${d.event.seq} body`);
    }
  });
}

function currentFakes(script) {
  return {
    getFact: (night, event, k) => (k === "__seq" ? event.seq : undefined),
    computeFacts: (night, event) => (script[event.seq] && script[event.seq].facts) || {},
    factKeywords: () => [],
    evaluate: (ruleset, get) => {
      const s = script[get("__seq")];
      if (!s) return { decision: ruleset.default.decision, reasons: [ruleset.default.reason], matched: [], matchedRules: [], trace: [], usedDefault: true };
      return { decision: s.decision, reasons: s.reasons, matched: s.matchedRules.map((r) => r.id), matchedRules: s.matchedRules, trace: [], usedDefault: s.matchedRules.length === 0 };
    },
  };
}
