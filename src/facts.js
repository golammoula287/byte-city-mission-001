"use strict";

// Facts and features (Rule Language §1.5, §1.6, §2). READ-ONLY: never modifies night or event.
// "Missing" is undefined here; computeFacts writes it as null.
// Numbers: plain JS numbers are exact up to 2^53 (Number.MAX_SAFE_INTEGER). Taka amounts and thresholds are whole
// numbers far below that, so plain numbers and Math.floor are exact. This is our documented assumption.

const { MONEY_OUT, EVENT_FIELDS, BUILTINS, FEATURES } = require("./keywords");

const EVENT_FIELD_SET = new Set(EVENT_FIELDS);
const BUILTIN_SET = new Set(BUILTINS);
const MINUTE_MS = 60000;
const DAY_MS = 86400000;

// Dotted path into an object, own keys only (never __proto__, constructor, ...). Absent or null -> undefined.
function readPath(obj, path) {
  let cur = obj;
  for (const part of path.split(".")) {
    if (cur === null || typeof cur !== "object" || Array.isArray(cur) || !Object.hasOwn(cur, part)) return undefined;
    cur = cur[part];
  }
  return cur === null ? undefined : cur;
}

function isScalar(v) {
  return typeof v === "string" || typeof v === "number" || typeof v === "boolean";
}

// Same key value: same JSON type and equal.
function sameValue(a, b) {
  return isScalar(a) && isScalar(b) && typeof a === typeof b && a === b;
}

function tsMsOf(ts) {
  return typeof ts === "string" ? Date.parse(ts) : NaN;
}

// History = valid processed events of this night before the current one, in seq order.
// Defensive: only entries with a lower seq than the current event are used.
function historyBefore(night, event) {
  const hist = night && Array.isArray(night.history) ? night.history : [];
  const seq = event && event.seq;
  const out = [];
  for (const h of hist) {
    if (!h || !h.event) continue;
    if (typeof seq === "number" && typeof h.seq === "number" && h.seq >= seq) continue;
    const tsMs = Number.isFinite(h.tsMs) ? h.tsMs : tsMsOf(h.event.ts);
    out.push({ ev: h.event, tsMs });
  }
  return out;
}

function qualifies(spec, ev, keyValue) {
  if (!ev || !spec.types.includes(ev.type)) return false;
  if (!sameValue(readPath(ev, spec.key), keyValue)) return false; // a past event with no value at the key never counts
  if (spec.filter && !spec.filter(ev)) return false;
  return true;
}

function computeFeature(spec, night, event) {
  const t = tsMsOf(event.ts);
  if (!Number.isFinite(t)) return undefined;
  const keyValue = readPath(event, spec.key);
  if (keyValue === undefined) return undefined; // the current event has no value at the key -> missing
  const hist = historyBefore(night, event);

  if (spec.kind === "mins_since" || spec.kind === "last_value") {
    for (let i = hist.length - 1; i >= 0; i--) {
      const { ev, tsMs } = hist[i];
      if (!qualifies(spec, ev, keyValue)) continue;
      if (spec.kind === "mins_since") return Number.isFinite(tsMs) ? Math.floor((t - tsMs) / MINUTE_MS) : undefined;
      return readPath(ev, spec.field); // the latest one decides; its missing value means missing
    }
    return undefined;
  }

  const from = t - spec.windowMin * MINUTE_MS;
  const picked = [];
  for (const { ev, tsMs } of hist) {
    if (Number.isFinite(tsMs) && tsMs >= from && tsMs <= t && qualifies(spec, ev, keyValue)) picked.push(ev);
  }
  if (spec.includeCurrent && qualifies(spec, event, keyValue)) picked.push(event);

  switch (spec.kind) {
    case "count":
      return picked.length;
    case "sum": {
      let s = 0;
      for (const ev of picked) {
        const a = readPath(ev, spec.field);
        if (typeof a === "number") s += a; // events without an amount are skipped
      }
      return s;
    }
    case "max": {
      let m;
      for (const ev of picked) {
        const a = readPath(ev, spec.field);
        if (typeof a === "number" && (m === undefined || a > m)) m = a;
      }
      return m; // undefined (missing) if none
    }
    case "distinct": {
      const seen = new Set();
      for (const ev of picked) {
        const v = readPath(ev, spec.field);
        if (v !== undefined) seen.add(typeof v + ":" + JSON.stringify(v)); // values of different types differ
      }
      return seen.size;
    }
    default:
      return undefined;
  }
}

function dayNumber(dateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!m) return undefined;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / DAY_MS;
}

function computeBuiltin(keyword, night, event) {
  const type = event.type;
  const isOut = MONEY_OUT.includes(type);
  const isTransfer = type === "TRANSFER";
  switch (keyword) {
    case "account.balance": {
      if (!isOut) return undefined;
      const b = night && night.balance;
      const v = b instanceof Map ? b.get(event.account_id) : b && typeof b === "object" ? b[event.account_id] : undefined;
      return typeof v === "number" ? v : undefined;
    }
    case "txn.hour": {
      if (!isOut || typeof event.ts !== "string") return undefined;
      const h = Number(event.ts.slice(11, 13)); // ts is always +06:00, the Dhaka clock
      return Number.isInteger(h) ? h : undefined;
    }
    case "txn.geo_is_home": {
      if (!isOut) return undefined;
      const geo = readPath(event, "geo");
      if (geo === undefined) return undefined; // card payments and bill payments carry no geo
      return geo === readPath(event, "customer.home_geo");
    }
    case "txn.amount_pct_of_monthly_avg": {
      if (!isOut) return undefined;
      const amount = readPath(event, "amount");
      const avg = readPath(event, "customer.avg_monthly_out");
      if (typeof amount !== "number" || typeof avg !== "number") return undefined;
      return Math.floor((amount * 100) / Math.max(1, avg));
    }
    case "counterparty.is_new": {
      if (!isTransfer) return undefined;
      return readPath(event, "counterparty.first_seen") === undefined;
    }
    case "counterparty.first_seen_days": {
      if (!isTransfer || typeof event.ts !== "string") return undefined;
      const fs = readPath(event, "counterparty.first_seen");
      if (typeof fs !== "string") return undefined;
      const a = dayNumber(event.ts.slice(0, 10)); // calendar date in Dhaka
      const b = dayNumber(fs);
      return a === undefined || b === undefined ? undefined : Math.round(a - b);
    }
    case "counterparty.confirmed_fraud": {
      if (!isTransfer) return undefined;
      const payee = readPath(event, "counterparty.account_id");
      if (payee === undefined) return undefined;
      const cf = night && night.confirmedFraud;
      if (cf instanceof Set) return cf.has(payee);
      if (Array.isArray(cf)) return cf.includes(payee);
      return false;
    }
    case "counterparty.mins_since_beneficiary_add": {
      if (!isTransfer) return undefined;
      const t = tsMsOf(event.ts);
      const payee = readPath(event, "counterparty.account_id");
      const cust = readPath(event, "customer.id");
      if (!Number.isFinite(t) || payee === undefined || cust === undefined) return undefined;
      const hist = historyBefore(night, event);
      for (let i = hist.length - 1; i >= 0; i--) {
        const { ev, tsMs } = hist[i];
        if (ev.type !== "BENEFICIARY_ADD") continue;
        if (!sameValue(readPath(ev, "customer.id"), cust)) continue;
        if (!sameValue(readPath(ev, "beneficiary.account_id"), payee)) continue;
        return Number.isFinite(tsMs) ? Math.floor((t - tsMs) / MINUTE_MS) : undefined;
      }
      return undefined;
    }
    default:
      return undefined;
  }
}

// value or undefined (= missing). Anything not in the keyword table is missing.
function getFact(night, event, keyword) {
  try {
    if (typeof keyword !== "string" || !event || typeof event !== "object") return undefined;
    if (keyword.startsWith("event.")) {
      return EVENT_FIELD_SET.has(keyword) ? readPath(event, keyword.slice(6)) : undefined;
    }
    if (BUILTIN_SET.has(keyword)) return computeBuiltin(keyword, night, event);
    if (Object.hasOwn(FEATURES, keyword)) return computeFeature(FEATURES[keyword], night, event);
    return undefined;
  } catch {
    return undefined;
  }
}

// { keyword: value | null } for every requested keyword, in the given order.
function computeFacts(night, event, keywords) {
  const out = {};
  for (const k of keywords || []) {
    const v = getFact(night, event, k);
    out[k] = v === undefined ? null : v;
  }
  return out;
}

module.exports = { getFact, computeFacts, readPath };
