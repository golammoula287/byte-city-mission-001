"use strict";

// The keyword table of Rule Language §2, as data. facts.js is driven by this file.
// Anything a rule names that is not listed here reads as missing (Rule Language §1.5, §1.6 item 5).

const MONEY_IN = ["SALARY_CREDIT", "REMITTANCE_IN"];
const MONEY_OUT = ["TRANSFER", "MFS_CASHOUT", "CARD_TXN", "BILL_PAY"];
const EVENT_TYPES = [
  "ANALYST_VERDICT", "BENEFICIARY_ADD", "BILL_PAY", "CARD_TXN", "DEVICE_CHANGE", "LOGIN", "MFS_CASHOUT",
  "PASSWORD_RESET", "REMITTANCE_IN", "RULES_UPDATE", "SALARY_CREDIT", "SESSION_END", "SESSION_START",
  "SIM_SWAP", "TRANSFER",
];

// Event fields a rule may read (Rule Language §2 "Event fields"). Any other event.* path is missing.
const EVENT_FIELDS = [
  "event.type", "event.amount", "event.account_id",
  "event.customer.id", "event.customer.segment", "event.customer.age_band", "event.customer.account_age_days",
  "event.customer.last_active_days", "event.customer.avg_monthly_out", "event.customer.home_geo",
  "event.geo", "event.device_id", "event.rail", "event.memo",
  "event.counterparty.account_id", "event.counterparty.bank", "event.counterparty.name", "event.counterparty.first_seen",
  "event.agent_id", "event.card_id",
  "event.merchant.id", "event.merchant.category", "event.merchant.country",
  "event.entry_mode", "event.biller_category", "event.source", "event.source_country", "event.success",
  "event.old_device_id", "event.new_device_id", "event.method",
  "event.beneficiary.account_id", "event.beneficiary.bank", "event.beneficiary.name",
  "event.ref_seq", "event.verdict",
];

// Built-in facts (Rule Language §1.5 item 2). Computed in facts.js.
const BUILTINS = [
  "account.balance", "txn.hour", "txn.geo_is_home", "txn.amount_pct_of_monthly_avg",
  "counterparty.is_new", "counterparty.first_seen_days", "counterparty.confirmed_fraud",
  "counterparty.mins_since_beneficiary_add",
];

// Feature definitions (Rule Language §2 "Features").
//   kind           count | sum | max | distinct | mins_since | last_value
//   types          event types that qualify
//   key            path shared with the current event (same account / customer / card / device / payee)
//   field          the value measured: amount for sum/max, the counted value for distinct, the returned value for last_value
//   filter         extra condition on a qualifying event
//   windowMin      window [t - W min, t], both ends included (count/sum/max/distinct only)
//   includeCurrent the current event also counts if it qualifies
// Empty value: count/sum/distinct -> 0; max/mins_since/last_value -> missing.
const OUT = MONEY_OUT;
const failedLogin = (ev) => ev.success === false;
const okLogin = (ev) => ev.success === true;
const firstSeenMissing = (ev) => {
  const cp = ev.counterparty;
  return !cp || typeof cp !== "object" || !Object.hasOwn(cp, "first_seen") || cp.first_seen === null;
};
const amountAtLeast = (n) => (ev) => typeof ev.amount === "number" && ev.amount >= n;
const amountAtMost = (n) => (ev) => typeof ev.amount === "number" && ev.amount <= n;

const FEATURES = {
  "f.agents_90m": { kind: "distinct", types: ["MFS_CASHOUT"], key: "account_id", field: "agent_id", windowMin: 90, includeCurrent: true },
  "f.bills_20m": { kind: "count", types: ["BILL_PAY"], key: "account_id", windowMin: 20, includeCurrent: false },
  "f.card_30m": { kind: "count", types: ["CARD_TXN"], key: "card_id", windowMin: 30, includeCurrent: false },
  "f.card_cnt_5m": { kind: "count", types: ["CARD_TXN"], key: "card_id", windowMin: 5, includeCurrent: false },
  "f.card_count_10m": { kind: "count", types: ["CARD_TXN"], key: "card_id", windowMin: 10, includeCurrent: false },
  "f.card_max_120m": { kind: "max", types: ["CARD_TXN"], key: "card_id", field: "amount", windowMin: 120, includeCurrent: true },
  "f.card_max_30m": { kind: "max", types: ["CARD_TXN"], key: "card_id", field: "amount", windowMin: 30, includeCurrent: false },
  "f.card_txn_15m": { kind: "count", types: ["CARD_TXN"], key: "card_id", windowMin: 15, includeCurrent: false },
  "f.cash_count_60m": { kind: "count", types: ["MFS_CASHOUT"], key: "customer.id", windowMin: 60, includeCurrent: false },
  "f.cash_max_45m": { kind: "max", types: ["MFS_CASHOUT"], key: "account_id", field: "amount", windowMin: 45, includeCurrent: false },
  "f.cashouts_10m": { kind: "count", types: ["MFS_CASHOUT"], key: "account_id", windowMin: 10, includeCurrent: false },
  "f.cp_senders_30m": { kind: "distinct", types: ["TRANSFER"], key: "counterparty.account_id", field: "account_id", windowMin: 30, includeCurrent: true },
  "f.cust_amt_60m": { kind: "sum", types: ["TRANSFER", "LOGIN"], key: "customer.id", field: "amount", windowMin: 60, includeCurrent: false },
  "f.dev_big_60m": { kind: "count", types: ["TRANSFER", "MFS_CASHOUT"], key: "device_id", filter: amountAtLeast(10000), windowMin: 60, includeCurrent: false },
  "f.dev_fail_30m": { kind: "count", types: ["LOGIN"], key: "device_id", filter: failedLogin, windowMin: 30, includeCurrent: false },
  "f.dev_people_60m": { kind: "distinct", types: ["LOGIN", "TRANSFER"], key: "device_id", field: "customer.id", windowMin: 60, includeCurrent: false },
  "f.devices_60m": { kind: "distinct", types: ["LOGIN"], key: "customer.id", field: "device_id", windowMin: 60, includeCurrent: false },
  "f.failed_25m": { kind: "count", types: ["LOGIN"], key: "customer.id", filter: failedLogin, windowMin: 25, includeCurrent: false },
  "f.last_memo": { kind: "last_value", types: ["TRANSFER"], key: "account_id", field: "memo" },
  "f.last_out_memo": { kind: "last_value", types: ["TRANSFER", "MFS_CASHOUT"], key: "account_id", field: "memo" },
  "f.last_reset_method": { kind: "last_value", types: ["PASSWORD_RESET"], key: "customer.id", field: "method" },
  "f.mins_since_device_change": { kind: "mins_since", types: ["DEVICE_CHANGE"], key: "customer.id" },
  "f.mins_since_fail": { kind: "mins_since", types: ["LOGIN"], key: "customer.id", filter: failedLogin },
  "f.mins_since_login": { kind: "mins_since", types: ["LOGIN"], key: "customer.id", filter: okLogin },
  "f.mins_since_out": { kind: "mins_since", types: OUT, key: "account_id" },
  "f.mins_since_reset": { kind: "mins_since", types: ["PASSWORD_RESET"], key: "customer.id" },
  "f.mins_since_sim_swap": { kind: "mins_since", types: ["SIM_SWAP"], key: "customer.id" },
  "f.new_device": { kind: "last_value", types: ["DEVICE_CHANGE"], key: "customer.id", field: "new_device_id" },
  "f.out_cnt_60m": { kind: "count", types: OUT, key: "account_id", windowMin: 60, includeCurrent: false },
  "f.out_new_sum_90m": { kind: "sum", types: ["TRANSFER"], key: "account_id", field: "amount", filter: firstSeenMissing, windowMin: 90, includeCurrent: false },
  "f.out_sum_30m_inc": { kind: "sum", types: OUT, key: "account_id", field: "amount", windowMin: 30, includeCurrent: true },
  "f.payers_60m": { kind: "distinct", types: ["TRANSFER"], key: "counterparty.account_id", field: "account_id", windowMin: 60, includeCurrent: false },
  "f.senders_15m": { kind: "distinct", types: ["TRANSFER"], key: "counterparty.account_id", field: "account_id", windowMin: 15, includeCurrent: true },
  "f.senders_to_cp_60m": { kind: "distinct", types: ["TRANSFER"], key: "counterparty.account_id", field: "account_id", windowMin: 60, includeCurrent: true },
  "f.small_card_10m": { kind: "count", types: ["CARD_TXN"], key: "card_id", filter: amountAtMost(100), windowMin: 10, includeCurrent: false },
  "f.tr_max_60m": { kind: "max", types: ["TRANSFER"], key: "account_id", field: "amount", windowMin: 60, includeCurrent: false },
};

// Template families: only the windows the table lists exist. Any other window is undefined (missing).
for (const n of [20, 30, 45, 60]) {
  FEATURES[`f.failed_logins_${n}m`] = { kind: "count", types: ["LOGIN"], key: "customer.id", filter: failedLogin, windowMin: n, includeCurrent: false };
}
for (const n of [10, 15, 20, 25, 30]) {
  FEATURES[`f.out_count_${n}m`] = { kind: "count", types: OUT, key: "account_id", windowMin: n, includeCurrent: false };
}
for (const n of [15, 30, 60, 90]) {
  FEATURES[`f.out_sum_${n}m`] = { kind: "sum", types: OUT, key: "account_id", field: "amount", windowMin: n, includeCurrent: false };
}

const FEATURE_NAMES = Object.keys(FEATURES).sort();
const KEYWORDS = [...EVENT_FIELDS, ...BUILTINS, ...FEATURE_NAMES];

module.exports = {
  MONEY_IN, MONEY_OUT, EVENT_TYPES,
  EVENT_FIELDS, BUILTINS, FEATURES, FEATURE_NAMES, KEYWORDS,
};
