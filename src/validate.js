"use strict";

const { EVENT_TYPES } = require("./keywords");
const own = (o, k) => Object.hasOwn(o, k);
const missing = (o, k) => !own(o, k) || o[k] === null;
const fail = (error) => ({ status: 400, error });
const string = (v) => typeof v === "string";
const int = (v, min = 0) => Number.isSafeInteger(v) && v >= min;
const timestamp = (v) => {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+06:00$/.test(v)) return false;
  const d = new Date(Date.parse(v) + 6 * 60 * 60 * 1000);
  return Number.isFinite(d.getTime()) && `${d.toISOString().slice(0, 19)}Z` === `${v.slice(0, 19)}Z`;
};
const date = (v) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;

function validateEvent(e) {
  if (!e || typeof e !== "object" || Array.isArray(e)) return fail("MALFORMED_JSON");
  for (const [k, valid] of [["session_id", string], ["seq", (v) => int(v, 1)], ["type", string], ["ts", timestamp], ["received_at", timestamp]]) {
    if (missing(e, k)) return fail("MISSING_FIELD");
    if (!valid(e[k])) return fail("INVALID_FIELD");
  }
  if (Date.parse(e.received_at) < Date.parse(e.ts)) return fail("INVALID_FIELD");
  if (!EVENT_TYPES.includes(e.type)) return fail("UNKNOWN_TYPE");

  function req(o, k, valid) {
    if (!o || typeof o !== "object" || Array.isArray(o)) return fail("INVALID_FIELD");
    if (missing(o, k)) return fail("MISSING_FIELD");
    return valid(o[k]) ? null : fail("INVALID_FIELD");
  }
  function fields(o, spec) {
    for (const [k, valid] of spec) { const result = req(o, k, valid); if (result) return result; }
    return null;
  }
  const str = string, nonneg = (v) => int(v, 0), pos = (v) => int(v, 1);
  const customer = () => {
    let r = req(e, "customer", (v) => v && typeof v === "object" && !Array.isArray(v)); if (r) return r;
    const c = e.customer;
    return fields(c, [["id", str], ["segment", (v) => ["STUDENT","SALARIED","BUSINESS","ELDERLY","EXPAT_FAMILY","GENERAL"].includes(v)], ["age_band", (v) => ["18-25","26-35","36-45","46-59","60+"].includes(v)], ["account_age_days", nonneg], ["last_active_days", nonneg], ["avg_monthly_out", nonneg], ["home_geo", str]]);
  };
  const block = (key, spec) => { const r = req(e, key, (v) => v && typeof v === "object" && !Array.isArray(v)); return r || fields(e[key], spec); };
  const amountFields = [["account_id", str], ["amount", pos]];
  let result = null;
  switch (e.type) {
    case "SESSION_START":
      result = block("config", [["night_start", timestamp], ["night_end", timestamp], ["hold_capacity_per_hour", nonneg], ["gap_timeout_ms", pos], ["accounts", (v) => Array.isArray(v) && v.length > 0], ["rules", (v) => !!v && typeof v === "object" && !Array.isArray(v)]]);
      if (!result) for (const a of e.config.accounts) { result = fields(a, [["account_id", str], ["customer_id", str], ["balance", nonneg]]); if (result) break; }
      break;
    case "ANALYST_VERDICT": result = fields(e, [["ref_seq", pos], ["verdict", (v) => ["FRAUD","LEGIT"].includes(v)]]); break;
    case "BENEFICIARY_ADD": result = customer() || block("beneficiary", [["account_id", str], ["bank", str], ["name", str]]); break;
    case "BILL_PAY": result = customer() || fields(e, amountFields) || fields(e, [["biller_category", str]]); break;
    case "CARD_TXN": result = customer() || fields(e, amountFields) || fields(e, [["card_id", str], ["entry_mode", (v) => ["ONLINE","POS"].includes(v)]]) || block("merchant", [["id", str], ["category", str], ["country", str]]); break;
    case "DEVICE_CHANGE": result = customer() || fields(e, [["old_device_id", str], ["new_device_id", str]]); break;
    case "LOGIN": result = customer() || fields(e, [["device_id", str], ["geo", str], ["success", (v) => typeof v === "boolean"]]); break;
    case "MFS_CASHOUT": result = customer() || fields(e, amountFields) || fields(e, [["agent_id", str], ["geo", str]]); break;
    case "PASSWORD_RESET": result = customer() || fields(e, [["device_id", str], ["method", str]]); break;
    case "REMITTANCE_IN": result = customer() || fields(e, amountFields) || fields(e, [["source_country", str]]); break;
    case "RULES_UPDATE": result = req(e, "rules", (v) => !!v && typeof v === "object" && !Array.isArray(v)); break;
    case "SALARY_CREDIT": result = customer() || fields(e, amountFields) || fields(e, [["source", str]]); break;
    case "SIM_SWAP": result = customer(); break;
    case "TRANSFER":
      result = customer() || fields(e, amountFields) || fields(e, [["rail", (v) => ["NPSB","BEFTN","RTGS","INTERNAL"].includes(v)], ["device_id", str], ["geo", str]]);
      if (!result) {
        result = req(e, "counterparty", (v) => v && typeof v === "object" && !Array.isArray(v)) || fields(e.counterparty, [["account_id", str], ["bank", str], ["name", str]]);
        if (!result && !own(e.counterparty, "first_seen")) result = fail("MISSING_FIELD");
        if (!result && e.counterparty.first_seen !== null && !date(e.counterparty.first_seen)) result = fail("INVALID_FIELD");
      }
      break;
  }
  if (result) return result;
  if (Object.hasOwn(e, "memo") && e.memo !== null && !string(e.memo) && ["TRANSFER","MFS_CASHOUT"].includes(e.type)) return fail("INVALID_FIELD");
  return null;
}

module.exports = { validateEvent };
