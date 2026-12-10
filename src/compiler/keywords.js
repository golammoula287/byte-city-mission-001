"use strict";

// Compact, compiler-local copy of the official Rule Language §2 vocabulary.
// The shared M3 keyword module is preferred by check.js once it is merged.
const EVENT_FIELDS = `event.type event.amount event.account_id event.customer.id event.customer.segment event.customer.age_band event.customer.account_age_days event.customer.last_active_days event.customer.avg_monthly_out event.customer.home_geo event.geo event.device_id event.rail event.memo event.counterparty.account_id event.counterparty.bank event.counterparty.name event.counterparty.first_seen event.agent_id event.card_id event.merchant.id event.merchant.category event.merchant.country event.entry_mode event.biller_category event.source event.source_country event.success event.old_device_id event.new_device_id event.method event.beneficiary.account_id event.beneficiary.bank event.beneficiary.name event.ref_seq event.verdict`.split(" ");

const BUILTINS = `account.balance txn.hour txn.geo_is_home txn.amount_pct_of_monthly_avg counterparty.is_new counterparty.first_seen_days counterparty.confirmed_fraud counterparty.mins_since_beneficiary_add`.split(" ");
const FEATURES = `f.agents_90m f.bills_20m f.card_30m f.card_cnt_5m f.card_count_10m f.card_max_120m f.card_max_30m f.card_txn_15m f.cash_count_60m f.cash_max_45m f.cashouts_10m f.cp_senders_30m f.cust_amt_60m f.dev_big_60m f.dev_fail_30m f.dev_people_60m f.devices_60m f.failed_25m f.failed_logins_20m f.failed_logins_30m f.failed_logins_45m f.failed_logins_60m f.last_memo f.last_out_memo f.last_reset_method f.mins_since_device_change f.mins_since_fail f.mins_since_login f.mins_since_out f.mins_since_reset f.mins_since_sim_swap f.new_device f.out_cnt_60m f.out_count_10m f.out_count_15m f.out_count_20m f.out_count_25m f.out_count_30m f.out_new_sum_90m f.out_sum_30m_inc f.out_sum_15m f.out_sum_30m f.out_sum_60m f.out_sum_90m f.payers_60m f.senders_15m f.senders_to_cp_60m f.small_card_10m f.tr_max_60m`.split(" ");

const DEFINITIONS = {
  "event.type": "current event type", "event.amount": "current money amount", "event.account_id": "current source account",
  "event.customer.id": "customer", "event.customer.segment": "customer segment", "event.customer.age_band": "customer age band",
  "event.customer.account_age_days": "customer account age in days", "event.customer.last_active_days": "days since last activity",
  "event.customer.avg_monthly_out": "average monthly outgoing amount", "event.customer.home_geo": "usual city or district",
  "event.geo": "current event location", "event.device_id": "current device", "event.rail": "transfer rail",
  "event.memo": "current transfer or cash-out memo", "event.counterparty.account_id": "payee account",
  "event.counterparty.bank": "payee bank", "event.counterparty.name": "payee name", "event.counterparty.first_seen": "first-paid date or null",
  "event.agent_id": "MFS agent", "event.card_id": "card", "event.merchant.id": "merchant", "event.merchant.category": "merchant category",
  "event.merchant.country": "merchant country", "event.entry_mode": "card entry mode", "event.biller_category": "bill category",
  "event.source": "salary source", "event.source_country": "remittance source country", "event.success": "login success",
  "event.old_device_id": "previous device", "event.new_device_id": "new device", "event.method": "password reset method",
  "event.beneficiary.account_id": "added beneficiary account", "event.beneficiary.bank": "beneficiary bank",
  "event.beneficiary.name": "beneficiary name", "event.ref_seq": "verdict reference sequence", "event.verdict": "analyst verdict",
  "account.balance": "available balance before this money-out event", "txn.hour": "Dhaka event hour",
  "txn.geo_is_home": "whether current geo equals customer home geo", "txn.amount_pct_of_monthly_avg": "floor(amount × 100 / max(1, monthly average out))",
  "counterparty.is_new": "whether transfer payee first_seen is null", "counterparty.first_seen_days": "calendar days since payee first seen",
  "counterparty.confirmed_fraud": "whether analysts confirmed this transfer payee as fraud", "counterparty.mins_since_beneficiary_add": "whole minutes since latest matching beneficiary add",
  "f.agents_90m": "distinct MFS agent ids on same-account MFS cash-outs in 90m; includes current event; 0 if empty",
  "f.bills_20m": "same-account bill payment count in 20m; excludes current event; 0 if empty",
  "f.card_30m": "same-card card payment count in 30m; excludes current event; 0 if empty",
  "f.card_cnt_5m": "same-card card payment count in 5m; excludes current event; 0 if empty",
  "f.card_count_10m": "same-card card payment count in 10m; excludes current event; 0 if empty",
  "f.card_max_120m": "largest same-card card payment amount in 120m; includes current event; missing if empty",
  "f.card_max_30m": "largest same-card card payment amount in 30m; excludes current event; missing if empty",
  "f.card_txn_15m": "same-card card payment count in 15m; excludes current event; 0 if empty",
  "f.cash_count_60m": "same-customer MFS cash-out count in 60m; excludes current event; 0 if empty",
  "f.cash_max_45m": "largest same-account MFS cash-out amount in 45m; excludes current event; missing if empty",
  "f.cashouts_10m": "same-account MFS cash-out count in 10m; excludes current event; 0 if empty",
  "f.cp_senders_30m": "distinct source accounts among same-payee transfers in 30m; includes current event; 0 if empty",
  "f.cust_amt_60m": "amount sum on same-customer transfers or logins in 60m; excludes current event; 0 if empty",
  "f.dev_big_60m": "same-device transfers or cash-outs amount at least 10000 count in 60m; excludes current event; 0 if empty",
  "f.dev_fail_30m": "same-device failed-login count in 30m; excludes current event; 0 if empty",
  "f.dev_people_60m": "distinct customers on same-device logins or transfers in 60m; excludes current event; 0 if empty",
  "f.devices_60m": "distinct devices on same-customer logins in 60m; excludes current event; 0 if empty",
  "f.failed_25m": "same-customer failed-login count in 25m; excludes current event; 0 if empty",
  "f.failed_logins_20m": "same-customer failed-login count in 20m; excludes current event; 0 if empty",
  "f.failed_logins_30m": "same-customer failed-login count in 30m; excludes current event; 0 if empty",
  "f.failed_logins_45m": "same-customer failed-login count in 45m; excludes current event; 0 if empty",
  "f.failed_logins_60m": "same-customer failed-login count in 60m; excludes current event; 0 if empty",
  "f.last_memo": "memo of latest earlier same-account transfer; missing if absent",
  "f.last_out_memo": "memo of latest earlier same-account transfer or MFS cash-out; missing if absent",
  "f.last_reset_method": "method of latest earlier same-customer password reset; missing if absent",
  "f.mins_since_device_change": "whole minutes since latest earlier same-customer device change; missing if absent",
  "f.mins_since_fail": "whole minutes since latest earlier same-customer failed login; missing if absent",
  "f.mins_since_login": "whole minutes since latest earlier same-customer successful login; missing if absent",
  "f.mins_since_out": "whole minutes since latest earlier same-account money-out; missing if absent",
  "f.mins_since_reset": "whole minutes since latest earlier same-customer password reset; missing if absent",
  "f.mins_since_sim_swap": "whole minutes since latest earlier same-customer SIM swap; missing if absent",
  "f.new_device": "new_device_id from latest earlier same-customer device change; missing if absent",
  "f.out_cnt_60m": "same-account money-out count in 60m; excludes current event; 0 if empty",
  "f.out_count_10m": "same-account money-out count in 10m; excludes current event; 0 if empty",
  "f.out_count_15m": "same-account money-out count in 15m; excludes current event; 0 if empty",
  "f.out_count_20m": "same-account money-out count in 20m; excludes current event; 0 if empty",
  "f.out_count_25m": "same-account money-out count in 25m; excludes current event; 0 if empty",
  "f.out_count_30m": "same-account money-out count in 30m; excludes current event; 0 if empty",
  "f.out_new_sum_90m": "same-account transfer amount sum in 90m to payees first_seen missing/null; excludes current event; 0 if empty",
  "f.out_sum_30m_inc": "same-account money-out amount sum in 30m; includes current event; 0 if empty",
  "f.out_sum_15m": "same-account money-out amount sum in 15m; excludes current event; 0 if empty",
  "f.out_sum_30m": "same-account money-out amount sum in 30m; excludes current event; 0 if empty",
  "f.out_sum_60m": "same-account money-out amount sum in 60m; excludes current event; 0 if empty",
  "f.out_sum_90m": "same-account money-out amount sum in 90m; excludes current event; 0 if empty",
  "f.payers_60m": "distinct source accounts among earlier same-payee transfers in 60m; excludes current event; 0 if empty",
  "f.senders_15m": "distinct source accounts among earlier same-payee transfers in 15m; includes current event; 0 if empty",
  "f.senders_to_cp_60m": "distinct source accounts among earlier same-payee transfers in 60m; includes current event; 0 if empty",
  "f.small_card_10m": "same-card card payments amount at most 100 count in 10m; excludes current event; 0 if empty",
  "f.tr_max_60m": "largest same-account transfer amount in 60m; excludes current event; missing if empty"
};

const KEYWORDS = [...EVENT_FIELDS, ...BUILTINS, ...FEATURES];

module.exports = { EVENT_FIELDS, BUILTINS, FEATURES, DEFINITIONS, KEYWORDS };
