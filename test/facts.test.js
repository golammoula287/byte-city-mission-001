"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { getFact, computeFacts } = require("../src/facts");
const { evaluate, factKeywords } = require("../src/evaluator");

// ---------- helpers ----------
const CUST = { id: "C-1", segment: "SALARIED", age_band: "26-35", account_age_days: 900, last_active_days: 1, avg_monthly_out: 30000, home_geo: "Rajshahi" };
const ts = (hhmmss, day = "10") => `2026-12-${day}T${hhmmss}+06:00`;
let seqCounter = 1;
function mk(type, time, extra = {}, day) {
  return { session_id: "S-T", seq: ++seqCounter, type, ts: ts(time, day), received_at: ts(time, day), customer: CUST, ...extra };
}
function night(events, opts = {}) {
  return {
    balance: new Map(Object.entries(opts.balance || { "A-1": 100000 })),
    confirmedFraud: new Set(opts.fraud || []),
    history: events.map((e) => ({ seq: e.seq, type: e.type, tsMs: Date.parse(e.ts), event: e })),
  };
}
const transfer = (time, extra = {}, day) => mk("TRANSFER", time, {
  account_id: "A-1", amount: 1000, rail: "NPSB", device_id: "D-1", geo: "Dhaka",
  counterparty: { account_id: "X-1", bank: "B", name: "N", first_seen: null }, ...extra,
}, day);
const card = (time, extra = {}) => mk("CARD_TXN", time, { account_id: "A-1", amount: 500, card_id: "K-1", merchant: { id: "M", category: "GROCERY", country: "BD" }, entry_mode: "POS", ...extra });
const cashout = (time, extra = {}) => mk("MFS_CASHOUT", time, { account_id: "A-1", amount: 2000, agent_id: "AG-1", geo: "Dhaka", ...extra });
const login = (time, success, extra = {}) => mk("LOGIN", time, { device_id: "D-1", geo: "Dhaka", success, ...extra });
const bill = (time, extra = {}) => mk("BILL_PAY", time, { account_id: "A-1", amount: 300, biller_category: "ELECTRICITY", ...extra });

// ---------- Night 0 acceptance ----------
test("Night 0 seq 6: exact facts and decision", () => {
  const data = require(path.join(__dirname, "..", "docs", "spec", "night0.json"));
  const events = data.deliveries.map((d) => d.event).sort((a, b) => a.seq - b.seq);
  const hist = events.filter((e) => e.seq <= 5);
  const current = events.find((e) => e.seq === 6);
  const n = { balance: new Map([["A-113", 80000]]), confirmedFraud: new Set(), history: hist.map((e) => ({ seq: e.seq, type: e.type, tsMs: Date.parse(e.ts), event: e })) };
  const ruleset = {
    version: "R-2", default: { decision: "APPROVE", reason: "NONE" },
    rules: [
      { id: "R-ATO-02", priority: 10, enabled: true, stop: true,
        when: { all: [
          { fact: "f.mins_since_sim_swap", op: "lte", value: 60 },
          { fact: "counterparty.is_new", op: "eq", value: true },
          { any: [{ fact: "event.amount", op: "gte", value: 50000 }, { fact: "f.out_count_10m", op: "gte", value: 1 }] }] },
        then: { decision: "DECLINE", reason: "ACCOUNT_TAKEOVER", freeze: true } },
      { id: "R-ATO-03", priority: 20, enabled: true, stop: false,
        when: { all: [{ fact: "f.failed_logins_45m", op: "gte", value: 2 }, { fact: "f.mins_since_sim_swap", op: "lte", value: 60 }] },
        then: { decision: "HOLD", reason: "ACCOUNT_TAKEOVER", freeze: false } },
    ],
  };
  const facts = computeFacts(n, current, factKeywords(ruleset));
  assert.deepEqual(facts, data.deliveries.find((d) => d.event.seq === 6).body.facts);
  const r = evaluate(ruleset, (k) => getFact(n, current, k));
  assert.equal(r.decision, "HOLD");
  assert.deepEqual(r.reasons, ["ACCOUNT_TAKEOVER"]);
  assert.deepEqual(r.matched, ["R-ATO-03"]);
});

// ---------- event fields ----------
test("event.* fields: table paths only, own keys only, null is missing, empty string present", () => {
  const e = transfer("23:00:00", { memo: "" });
  assert.equal(getFact(night([]), e, "event.amount"), 1000);
  assert.equal(getFact(night([]), e, "event.counterparty.first_seen"), undefined);
  assert.equal(getFact(night([]), e, "event.memo"), "");
  assert.equal(getFact(night([]), e, "event.seq"), undefined); // not in the table
  assert.equal(getFact(night([]), e, "event.received_at"), undefined);
  assert.equal(getFact(night([]), e, "event.card_id"), undefined);
  assert.equal(getFact(night([]), e, "event.customer.constructor"), undefined);
  assert.equal(getFact(night([]), e, "event.__proto__"), undefined);
  assert.equal(getFact(night([]), e, "undefined.risk_score"), undefined);
});

// ---------- built-ins ----------
test("built-ins", () => {
  const e = transfer("00:30:00", { amount: 45000, counterparty: { account_id: "X-1", bank: "B", name: "N", first_seen: "2026-11-30" } }, "11");
  const n = night([], { balance: { "A-1": 70000 }, fraud: ["X-1"] });
  assert.equal(getFact(n, e, "account.balance"), 70000);
  assert.equal(getFact(n, e, "txn.hour"), 0);
  assert.equal(getFact(n, e, "txn.geo_is_home"), false);
  assert.equal(getFact(n, e, "txn.amount_pct_of_monthly_avg"), 150);
  assert.equal(getFact(n, e, "counterparty.is_new"), false);
  assert.equal(getFact(n, e, "counterparty.first_seen_days"), 11); // across a month boundary and midnight
  assert.equal(getFact(n, e, "counterparty.confirmed_fraud"), true);
  assert.equal(getFact(n, e, "counterparty.mins_since_beneficiary_add"), undefined);
  // not on other events
  const c = card("23:00:00");
  assert.equal(getFact(n, c, "txn.geo_is_home"), undefined);
  assert.equal(getFact(n, c, "counterparty.is_new"), undefined);
  assert.equal(getFact(n, c, "counterparty.confirmed_fraud"), undefined);
  assert.equal(getFact(n, login("23:00:00", true), "account.balance"), undefined);
  assert.equal(getFact(n, login("23:00:00", true), "txn.hour"), undefined);
  // avg 0 -> divide by 1, floor
  const z = transfer("23:00:00", { amount: 7, customer: { ...CUST, avg_monthly_out: 0 } });
  assert.equal(getFact(n, z, "txn.amount_pct_of_monthly_avg"), 700);
  const f = transfer("23:00:00", { amount: 1, customer: { ...CUST, avg_monthly_out: 3 } });
  assert.equal(getFact(n, f, "txn.amount_pct_of_monthly_avg"), 33);
});

test("mins_since_beneficiary_add: same customer and same payee, latest one", () => {
  const b1 = mk("BENEFICIARY_ADD", "22:00:00", { beneficiary: { account_id: "X-1", bank: "B", name: "N" } });
  const b2 = mk("BENEFICIARY_ADD", "22:30:00", { beneficiary: { account_id: "X-1", bank: "B", name: "N" } });
  const other = mk("BENEFICIARY_ADD", "22:50:00", { beneficiary: { account_id: "X-9", bank: "B", name: "N" } });
  const e = transfer("23:00:59");
  assert.equal(getFact(night([b1, b2, other]), e, "counterparty.mins_since_beneficiary_add"), 30);
});

// ---------- windows ----------
test("window includes both ends: exactly W minutes back counts, W minutes + 1 s does not", () => {
  const atEdge = transfer("22:50:00");
  const justOut = transfer("22:49:59");
  const e = transfer("23:00:00");
  assert.equal(getFact(night([atEdge]), e, "f.out_count_10m"), 1);
  assert.equal(getFact(night([justOut]), e, "f.out_count_10m"), 0);
});

test("current event: excluded by most features, included by the six", () => {
  const e = transfer("23:00:00", { amount: 5000 });
  const n = night([]);
  assert.equal(getFact(n, e, "f.out_sum_30m"), 0);
  assert.equal(getFact(n, e, "f.out_sum_30m_inc"), 5000);
  assert.equal(getFact(n, e, "f.payers_60m"), 0);
  assert.equal(getFact(n, e, "f.senders_to_cp_60m"), 1);
  assert.equal(getFact(n, e, "f.senders_15m"), 1);
  assert.equal(getFact(n, e, "f.cp_senders_30m"), 1);
  assert.equal(getFact(n, e, "f.agents_90m"), 0); // a transfer is not an MFS cash-out
  const c = cashout("23:00:00");
  assert.equal(getFact(n, c, "f.agents_90m"), 1);
  const k = card("23:00:00", { amount: 900 });
  assert.equal(getFact(n, k, "f.card_max_120m"), 900);
  assert.equal(getFact(n, k, "f.card_max_30m"), undefined);
});

test("missing key on the current event makes the feature missing, not 0", () => {
  const e = transfer("23:00:00");
  const n = night([card("22:55:00")]);
  assert.equal(getFact(n, e, "f.card_30m"), undefined);
  assert.equal(getFact(n, card("23:00:00"), "f.senders_15m"), undefined);
  assert.equal(getFact(n, bill("23:00:00"), "f.dev_big_60m"), undefined); // bill payments have no device
});

test("counts, sums, max and distinct over history", () => {
  const n = night([
    transfer("22:10:00", { amount: 20000 }),
    cashout("22:20:00", { amount: 15000, agent_id: "AG-1" }),
    cashout("22:30:00", { amount: 9000, agent_id: "AG-2" }),
    card("22:40:00", { amount: 50 }),
    card("22:45:00", { amount: 80 }),
    bill("22:50:00"),
    transfer("22:55:00", { amount: 3000, account_id: "A-2", customer: { ...CUST, id: "C-2" } }),
  ]);
  const e = transfer("23:00:00", { amount: 100 });
  assert.equal(getFact(n, e, "f.out_cnt_60m"), 6); // A-1 only: transfer, 2 cash-outs, 2 cards, bill
  assert.equal(getFact(n, e, "f.out_sum_60m"), 44430);
  assert.equal(getFact(n, e, "f.cashouts_10m"), 0);
  assert.equal(getFact(n, e, "f.cash_max_45m"), 15000);
  assert.equal(getFact(n, e, "f.tr_max_60m"), 20000);
  assert.equal(getFact(n, e, "f.dev_big_60m"), 1); // the 15000 cash-out has no device_id, so it never counts
  assert.equal(getFact(n, e, "f.cp_senders_30m"), 2); // A-2 earlier + this one
  assert.equal(getFact(n, e, "f.payers_60m"), 2); // A-1 and A-2 earlier, this one excluded
  assert.equal(getFact(n, e, "f.out_new_sum_90m"), 20000);
  assert.equal(getFact(n, e, "f.cust_amt_60m"), 20000); // transfers (and logins without amount) of C-1 only
  assert.equal(getFact(n, e, "f.mins_since_out"), 10);
  assert.equal(getFact(n, card("22:50:00"), "f.small_card_10m"), 2);
  assert.equal(getFact(n, card("22:50:00"), "f.card_cnt_5m"), 1);
});

test("logins, devices, resets and SIM swaps", () => {
  const n = night([
    login("22:00:00", false, { device_id: "D-1" }),
    login("22:20:00", false, { device_id: "D-2" }),
    login("22:40:00", true, { device_id: "D-3", customer: { ...CUST, id: "C-2" } }),
    login("22:45:00", true, { device_id: "D-2" }),
    mk("PASSWORD_RESET", "22:46:00", { device_id: "D-2", method: "CALL_CENTER" }),
    mk("DEVICE_CHANGE", "22:47:00", { old_device_id: "D-1", new_device_id: "D-2" }),
    mk("SIM_SWAP", "22:48:30"),
  ]);
  const e = transfer("23:00:00", { device_id: "D-2" });
  assert.equal(getFact(n, e, "f.failed_logins_60m"), 2);
  assert.equal(getFact(n, e, "f.failed_logins_45m"), 1);
  assert.equal(getFact(n, e, "f.failed_25m"), 0);
  assert.equal(getFact(n, e, "f.mins_since_fail"), 40);
  assert.equal(getFact(n, e, "f.mins_since_login"), 15);
  assert.equal(getFact(n, e, "f.devices_60m"), 2); // D-1, D-2 (D-3 is another customer)
  assert.equal(getFact(n, e, "f.dev_fail_30m"), 0); // the 22:20 failure on D-2 is 40 min back, outside 30
  assert.equal(getFact(n, e, "f.dev_people_60m"), 1);
  assert.equal(getFact(n, e, "f.last_reset_method"), "CALL_CENTER");
  assert.equal(getFact(n, e, "f.mins_since_reset"), 14);
  assert.equal(getFact(n, e, "f.new_device"), "D-2");
  assert.equal(getFact(n, e, "f.mins_since_device_change"), 13);
  assert.equal(getFact(n, e, "f.mins_since_sim_swap"), 11); // 11 min 30 s, floored
  assert.equal(getFact(night([]), e, "f.mins_since_sim_swap"), undefined);
  assert.equal(getFact(night([]), e, "f.failed_logins_60m"), 0);
});

test("last memo: the latest event decides, a null memo there is missing, empty string is present", () => {
  const e = () => transfer("23:00:00"); // created after its history, so it has the highest seq
  assert.equal(getFact(night([transfer("22:00:00", { memo: "rent" }), transfer("22:10:00", { memo: null })]), e(), "f.last_memo"), undefined);
  assert.equal(getFact(night([transfer("22:00:00", { memo: "rent" }), transfer("22:10:00")]), e(), "f.last_memo"), undefined);
  assert.equal(getFact(night([transfer("22:10:00", { memo: "" })]), e(), "f.last_memo"), "");
  assert.equal(getFact(night([transfer("22:00:00", { memo: "rent" }), cashout("22:10:00", { memo: "cash" })]), e(), "f.last_memo"), "rent");
  assert.equal(getFact(night([transfer("22:00:00", { memo: "rent" }), cashout("22:10:00", { memo: "cash" })]), e(), "f.last_out_memo"), "cash");
});

test("history entries at or after the current seq are ignored; computeFacts writes null", () => {
  const n = night([transfer("22:59:00")]);
  const e = transfer("23:00:00");
  n.history.push({ seq: e.seq, type: e.type, tsMs: Date.parse(e.ts), event: e }); // pushed too early by mistake
  assert.equal(getFact(n, e, "f.out_count_10m"), 1);
  assert.deepEqual(computeFacts(n, e, ["f.out_count_10m", "f.tr_max_60m", "f.card_30m", "undefined.x"]),
    { "f.out_count_10m": 1, "f.tr_max_60m": 1000, "f.card_30m": null, "undefined.x": null });
});

test("facts never modify night or event", () => {
  const e = transfer("23:00:00");
  const n = night([transfer("22:59:00")]);
  const before = JSON.stringify({ e, h: n.history });
  for (const k of require("../src/keywords").KEYWORDS) getFact(n, e, k);
  assert.equal(JSON.stringify({ e, h: n.history }), before);
});

test("every windowed feature on a card payment", () => {
  const n = night([
    cashout("22:40:00", { amount: 15000, agent_id: "AG-1" }),
    login("22:35:00", false),
    bill("22:45:00", { amount: 300 }),
    card("22:52:00", { amount: 60 }),
    card("22:56:00", { amount: 700 }),
    transfer("22:58:00", { amount: 2000, counterparty: { account_id: "X-1", bank: "B", name: "N", first_seen: "2026-12-01" } }),
  ]);
  const e = card("23:00:00", { amount: 90 });
  const expect = {
    "f.card_cnt_5m": 1, "f.card_count_10m": 2, "f.card_txn_15m": 2, "f.card_30m": 2,
    "f.card_max_30m": 700, "f.card_max_120m": 700, "f.small_card_10m": 1,
    "f.bills_20m": 1, "f.cashouts_10m": 0, "f.cash_count_60m": 1, "f.agents_90m": 1,
    "f.out_count_15m": 4, "f.out_count_20m": 5, "f.out_count_25m": 5, "f.out_count_30m": 5,
    "f.out_sum_15m": 3060, "f.out_sum_90m": 18060, "f.out_sum_30m_inc": 18150,
    "f.out_new_sum_90m": 0, "f.failed_logins_20m": 0, "f.failed_logins_30m": 1,
    "f.mins_since_out": 2, "f.tr_max_60m": 2000,
    "f.dev_big_60m": null, "f.payers_60m": null, // a card payment has no device and no payee
  };
  assert.deepEqual(computeFacts(n, e, Object.keys(expect)), expect);
});

test("every feature in the keyword table is exercised by this file", () => {
  const src = require("node:fs").readFileSync(__filename, "utf8");
  const missing = require("../src/keywords").FEATURE_NAMES.filter((k) => !src.includes(`"${k}"`));
  assert.deepEqual(missing, []);
});
