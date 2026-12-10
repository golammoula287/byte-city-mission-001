"use strict";

// Compiler-local copy of the official Rule Language §2 vocabulary.
// The shared M3 keyword module is preferred by check.js once it is merged.
const EVENT_FIELDS = `event.type event.amount event.account_id event.customer.id event.customer.segment event.customer.age_band event.customer.account_age_days event.customer.last_active_days event.customer.avg_monthly_out event.customer.home_geo event.geo event.device_id event.rail event.memo event.counterparty.account_id event.counterparty.bank event.counterparty.name event.counterparty.first_seen event.agent_id event.card_id event.merchant.id event.merchant.category event.merchant.country event.entry_mode event.biller_category event.source event.source_country event.success event.old_device_id event.new_device_id event.method event.beneficiary.account_id event.beneficiary.bank event.beneficiary.name event.ref_seq event.verdict`.split(" ");

const BUILTINS = `account.balance txn.hour txn.geo_is_home txn.amount_pct_of_monthly_avg counterparty.is_new counterparty.first_seen_days counterparty.confirmed_fraud counterparty.mins_since_beneficiary_add`.split(" ");
const FEATURES = `f.agents_90m f.bills_20m f.card_30m f.card_cnt_5m f.card_count_10m f.card_max_120m f.card_max_30m f.card_txn_15m f.cash_count_60m f.cash_max_45m f.cashouts_10m f.cp_senders_30m f.cust_amt_60m f.dev_big_60m f.dev_fail_30m f.dev_people_60m f.devices_60m f.failed_25m f.failed_logins_20m f.failed_logins_30m f.failed_logins_45m f.failed_logins_60m f.last_memo f.last_out_memo f.last_reset_method f.mins_since_device_change f.mins_since_fail f.mins_since_login f.mins_since_out f.mins_since_reset f.mins_since_sim_swap f.new_device f.out_cnt_60m f.out_count_10m f.out_count_15m f.out_count_20m f.out_count_25m f.out_count_30m f.out_new_sum_90m f.out_sum_30m_inc f.out_sum_15m f.out_sum_30m f.out_sum_60m f.out_sum_90m f.payers_60m f.senders_15m f.senders_to_cp_60m f.small_card_10m f.tr_max_60m`.split(" ");

const DEFINITIONS = {
  "event.type": "current type", "event.amount": "current amount", "event.account_id": "source account",
  "event.customer.id": "customer", "event.customer.segment": "customer segment", "event.customer.age_band": "age band",
  "event.customer.account_age_days": "account age days", "event.customer.last_active_days": "days inactive",
  "event.customer.avg_monthly_out": "average monthly outgoing amount", "event.customer.home_geo": "home city/district",
  "event.geo": "current location", "event.device_id": "current device", "event.rail": "transfer rail",
  "event.memo": "current transfer/cash-out memo", "event.counterparty.account_id": "payee account",
  "event.counterparty.bank": "payee bank", "event.counterparty.name": "payee name", "event.counterparty.first_seen": "first-paid date/null",
  "event.agent_id": "MFS agent", "event.card_id": "card", "event.merchant.id": "merchant", "event.merchant.category": "merchant category",
  "event.merchant.country": "merchant country", "event.entry_mode": "card entry mode", "event.biller_category": "bill category",
  "event.source": "salary source", "event.source_country": "remittance country", "event.success": "login success",
  "event.old_device_id": "old device", "event.new_device_id": "new device", "event.method": "password-reset method",
  "event.beneficiary.account_id": "added beneficiary account", "event.beneficiary.bank": "beneficiary bank",
  "event.beneficiary.name": "beneficiary name", "event.ref_seq": "verdict reference sequence", "event.verdict": "analyst verdict",
  "account.balance": "available balance before money-out", "txn.hour": "Dhaka event hour",
  "txn.geo_is_home": "current location equals home geo", "txn.amount_pct_of_monthly_avg": "floor(amount×100/max(1,monthly outgoing avg))",
  "counterparty.is_new": "payee first_seen is null", "counterparty.first_seen_days": "calendar days since first paid",
  "counterparty.confirmed_fraud": "analyst-confirmed fraudulent payee", "counterparty.mins_since_beneficiary_add": "whole minutes since latest matching beneficiary add",
  "f.agents_90m": "distinct MFS agents on acct MFS cash-outs, 90m; includes current; 0 empty",
  "f.bills_20m": "acct bill-pay count, 20m; excludes current; 0 empty",
  "f.card_30m": "card-pay count, 30m; excludes current; 0 empty",
  "f.card_cnt_5m": "card-pay count, 5m; excludes current; 0 empty",
  "f.card_count_10m": "card-pay count, 10m; excludes current; 0 empty",
  "f.card_max_120m": "largest card-pay amount, 120m; includes current; missing empty",
  "f.card_max_30m": "largest card-pay amount, 30m; excludes current; missing empty",
  "f.card_txn_15m": "card-pay count, 15m; excludes current; 0 empty",
  "f.cash_count_60m": "cust MFS cash-out count, 60m; excludes current; 0 empty",
  "f.cash_max_45m": "largest acct MFS cash-out amount, 45m; excludes current; missing empty",
  "f.cashouts_10m": "acct MFS cash-out count, 10m; excludes current; 0 empty",
  "f.cp_senders_30m": "distinct source accts among payee transfers, 30m; includes current; 0 empty",
  "f.cust_amt_60m": "amount sum on cust transfers/logins, 60m; excludes current; 0 empty",
  "f.dev_big_60m": "same-device transfers/cash-outs ≥10000 count, 60m; excludes current; 0 empty",
  "f.dev_fail_30m": "same-device failed-login count, 30m; excludes current; 0 empty",
  "f.dev_people_60m": "distinct customers on same-device logins/transfers, 60m; excludes current; 0 empty",
  "f.devices_60m": "distinct devices on cust logins, 60m; excludes current; 0 empty",
  "f.failed_25m": "cust failed-login count, 25m; excludes current; 0 empty",
  "f.failed_logins_20m": "cust failed-login count, 20m; excludes current; 0 empty",
  "f.failed_logins_30m": "cust failed-login count, 30m; excludes current; 0 empty",
  "f.failed_logins_45m": "cust failed-login count, 45m; excludes current; 0 empty",
  "f.failed_logins_60m": "cust failed-login count, 60m; excludes current; 0 empty",
  "f.last_memo": "latest prior acct transfer memo; missing if none",
  "f.last_out_memo": "latest prior acct transfer/MFS cash-out memo; missing if none",
  "f.last_reset_method": "latest prior cust password-reset method; missing if none",
  "f.mins_since_device_change": "whole minutes since latest prior cust device change; missing if none",
  "f.mins_since_fail": "whole minutes since latest prior cust failed login; missing if none",
  "f.mins_since_login": "whole minutes since latest prior cust successful login; missing if none",
  "f.mins_since_out": "whole minutes since latest prior acct money-out; missing if none",
  "f.mins_since_reset": "whole minutes since latest prior cust password reset; missing if none",
  "f.mins_since_sim_swap": "whole minutes since latest prior cust SIM swap; missing if none",
  "f.new_device": "new_device_id from latest prior cust device change; missing if none",
  "f.out_cnt_60m": "acct money-out count, 60m; excludes current; 0 empty",
  "f.out_count_10m": "acct money-out count, 10m; excludes current; 0 empty",
  "f.out_count_15m": "acct money-out count, 15m; excludes current; 0 empty",
  "f.out_count_20m": "acct money-out count, 20m; excludes current; 0 empty",
  "f.out_count_25m": "acct money-out count, 25m; excludes current; 0 empty",
  "f.out_count_30m": "acct money-out count, 30m; excludes current; 0 empty",
  "f.out_new_sum_90m": "acct transfer amount sum to payees with first_seen null/missing, 90m; excludes current; 0 empty",
  "f.out_sum_30m_inc": "acct money-out amount sum, 30m; includes current; 0 empty",
  "f.out_sum_15m": "acct money-out amount sum, 15m; excludes current; 0 empty",
  "f.out_sum_30m": "acct money-out amount sum, 30m; excludes current; 0 empty",
  "f.out_sum_60m": "acct money-out amount sum, 60m; excludes current; 0 empty",
  "f.out_sum_90m": "acct money-out amount sum, 90m; excludes current; 0 empty",
  "f.payers_60m": "distinct source accts among prior payee transfers, 60m; excludes current; 0 empty",
  "f.senders_15m": "distinct source accts among prior payee transfers, 15m; includes current; 0 empty",
  "f.senders_to_cp_60m": "distinct source accts among prior payee transfers, 60m; includes current; 0 empty",
  "f.small_card_10m": "card-pay count amount ≤100, 10m; excludes current; 0 empty",
  "f.tr_max_60m": "largest acct transfer amount, 60m; excludes current; missing empty"
};

const KEYWORDS = [...EVENT_FIELDS, ...BUILTINS, ...FEATURES];

module.exports = { EVENT_FIELDS, BUILTINS, FEATURES, DEFINITIONS, KEYWORDS };
