"use strict";

const { FEATURES, DEFINITIONS } = require("./keywords");

function outsideQuotes(text) {
  return text.replace(/"(?:\\.|[^"\\])*"/gs, (quoted) => " ".repeat(quoted.length));
}

function normalizeApostrophes(text) {
  return text.replace(/[‘’]/g, "'").replace(/[“”]/g, '"');
}

function extractOutcome(text) {
  const clean = normalizeApostrophes(outsideQuotes(String(text))).toLowerCase();
  const decisionPatterns = [
    ["APPROVE", /\bapprove\s+it\b/g],
    ["HOLD", /\bhold\s+it(?:\s+for\s+the\s+analysts)?\b/g],
    ["DECLINE", /\bdecline\s+it\b/g]
  ];
  const decisions = decisionPatterns.flatMap(([decision, regex]) => [...clean.matchAll(regex)].map(() => decision));
  const reasons = [
    ["ACCOUNT_TAKEOVER", /\bas\s+an?\s+account\s+takeover\b/g],
    ["MULE_ACTIVITY", /\bas\s+mule\s+activity\b/g],
    ["SOCIAL_ENGINEERING_SCAM", /\bas\s+a\s+social\s+engineering\s+scam\b/g],
    ["CARD_TESTING", /\bas\s+card\s+testing\b/g],
    ["DORMANT_REACTIVATION", /\bas\s+a\s+dormant\s+reactivation\b/g],
    ["NONE", /\bwith\s+no\s+fraud\s+reason\b/g]
  ].flatMap(([reason, regex]) => [...clean.matchAll(regex)].map(() => reason));
  const stopTrue = [...clean.matchAll(/\b(?:and\s+)?do\s+not\s+check\s+any\s+further\s+rules\b|\b(?:and\s+)?don't\s+check\s+any\s+further\s+rules\b/g)].length;
  const stopFalse = [...clean.matchAll(/\band\s+keep\s+checking\s+the\s+rest\b/g)].length;
  if (decisions.length !== 1 || reasons.length !== 1 || stopTrue + stopFalse !== 1) return null;
  const decision = decisions[0];
  const freeze = /\bfreeze\s+the\s+account\b/.test(clean);
  if (freeze && decision !== "DECLINE") return null;
  return {
    decision,
    reason: reasons[0],
    freeze,
    stop: stopTrue === 1
  };
}

function quotedValues(text) {
  return [...text.matchAll(/"((?:\\.|[^"\\])*)"/gs)].map((match) => match[1].replace(/\\(["\\])/g, "$1"));
}

function parseTypedLiteral(text) {
  const value = text.trim().replace(/[.,;!?]+$/, "").trim();
  if (/^true$/i.test(value)) return { ok: true, value: true };
  if (/^false$/i.test(value)) return { ok: true, value: false };
  if (/^null$/i.test(value)) return { ok: true, value: null };
  const numeric = value.match(/^(?:the\s+)?number\s+(-?\d+)$/i);
  if (numeric) return { ok: true, value: Number(numeric[1]) };
  const string = value.match(/^the\s+string\s+("(?:\\.|[^"\\])*")$/is);
  if (string) return { ok: true, value: quotedValues(string[1])[0] };
  const quotes = quotedValues(value);
  if (quotes.length === 1 && /^\s*"/.test(value)) return { ok: true, value: quotes[0] };
  const enumMap = new Map([
    ["transfer", "TRANSFER"], ["login", "LOGIN"], ["MFS cash-out".toLowerCase(), "MFS_CASHOUT"],
    ["card payment", "CARD_TXN"], ["bill payment", "BILL_PAY"], ["RTGS", "RTGS"], ["NPSB", "NPSB"],
    ["BEFTN", "BEFTN"], ["INTERNAL", "INTERNAL"], ["elderly customers", "ELDERLY"], ["elderly", "ELDERLY"],
    ["aged 60 or more", "60+"], ["FRAUD", "FRAUD"], ["LEGIT", "LEGIT"], ["ONLINE", "ONLINE"], ["POS", "POS"]
  ]);
  const enumPhrase = value.match(/^sent by\s+(NPSB|BEFTN|RTGS|INTERNAL)$/i);
  if (enumPhrase) return { ok: true, value: enumPhrase[1].toUpperCase() };
  const normalized = value.toLowerCase();
  if (enumMap.has(normalized)) return { ok: true, value: enumMap.get(normalized) };
  if (/^-?\d+$/.test(value)) return { ok: true, value: Number(value) };
  return { ok: false };
}

function splitTopLevel(text, separatorRegex) {
  const masked = outsideQuotes(text);
  const results = [];
  let depth = 0;
  let last = 0;
  for (const match of masked.matchAll(separatorRegex)) {
    const index = match.index;
    for (let i = last; i < index; i += 1) {
      if (masked[i] === "(") depth += 1;
      if (masked[i] === ")") depth -= 1;
    }
    if (depth === 0) {
      results.push(text.slice(last, index).trim());
      last = index + match[0].length;
    }
  }
  if (!results.length) return null;
  results.push(text.slice(last).trim());
  return results.every(Boolean) ? results : null;
}

function cleanCondition(text) {
  return text.trim()
    .replace(/^(?:if|when)\s+/i, "")
    .replace(/^(?:three|two|four|five|six|\d+)\s+things?\s+come\s+together\s*:\s*/i, "")
    .replace(/^on top of both of those\s+/i, "")
    .replace(/^once\s+that\s+matches?.*$/is, "")
    .replace(/[.!?;,]+\s*$/g, "")
    .trim();
}

const FACT_PHRASES = [
  [/\bamount percentage of (?:the )?(?:customer's )?monthly average(?: outgoing)?\b/i, "txn.amount_pct_of_monthly_avg"],
  [/\b(?:the\s+)?available balance(?: of (?:the )?(?:source )?account)?\b/i, "account.balance"],
  [/\b(?:the\s+)?(?:Dhaka )?(?:hour|hour of the day)\b/i, "txn.hour"],
  [/\b(?:the\s+)?(?:geo|location) (?:is|matches|equals) (?:the )?(?:customer's|customer’s) (?:home|usual (?:city|location))\b/i, "txn.geo_is_home"],
  [/\b(?:amount as a )?percentage of (?:the )?(?:customer's )?monthly average(?: outgoing)?\b/i, "txn.amount_pct_of_monthly_avg"],
  [/\b(?:payee|beneficiary) (?:they|this customer) (?:has )?never paid before\b/i, "counterparty.is_new"],
  [/\b(?:this )?(?:payee|beneficiary) is new\b/i, "counterparty.is_new"],
  [/\b(?:calendar )?days? since (?:the )?(?:payee|counterparty) (?:was )?first (?:paid|seen)\b/i, "counterparty.first_seen_days"],
  [/\b(?:the )?(?:payee|counterparty) (?:was )?first paid\b/i, "counterparty.first_seen_days"],
  [/\b(?:payee|counterparty) (?:is )?confirmed fraud(?:ster)?\b/i, "counterparty.confirmed_fraud"],
  [/\bminutes? since (?:the )?(?:payee|beneficiary) (?:was )?added\b/i, "counterparty.mins_since_beneficiary_add"],
  [/\b(?:customer )?(?:last )?added this payee\b/i, "counterparty.mins_since_beneficiary_add"],
  [/\b(?:(?:customer's|customer’s|their) (?:latest )?)?SIM(?: swap was| (?:was )?swapped?)\b/i, "f.mins_since_sim_swap"],
  [/\bfailed to log in\b|\bfailed logins?\b/i, "__failed_login_count__"],
  [/\b(?:sum|total amount) of outgoing payments?\b/i, "__out_sum__"],
  [/\b(?:number of )?outgoing payments?\b/i, "__out_count__"],
  [/\b(?:number of )?card payments?\b/i, "__card_count__"],
  [/\blargest (?:card payment|payment) amount\b/i, "__card_max__"],
  [/\b(?:number of )?MFS cash-outs?\b/i, "__cash_count__"],
  [/\b(?:number of )?bill payments?\b/i, "__bill_count__"],
  [/\b(?:number of )?different (?:source )?accounts? (?:that )?(?:sent|paid|transferred) to (?:this )?(?:payee|beneficiary)\b/i, "__payee_senders__"],
  [/\b(?:same )?device (?:has )?(?:seen|had|been used by)\b/i, "__device_people__"],
  [/\b(?:the )?last (?:transfer )?memo\b/i, "f.last_memo"],
  [/\b(?:last )?(?:successful )?login\b/i, "f.mins_since_login"],
  [/\b(?:latest )?(?:password )?reset method\b/i, "f.last_reset_method"],
  [/\b(?:latest )?new device\b/i, "f.new_device"],
  [/\b(?:latest )?device change\b/i, "f.mins_since_device_change"],
  [/\b(?:latest )?password reset\b/i, "f.mins_since_reset"],
  [/\b(?:latest )?failed login\b/i, "f.mins_since_fail"],
  [/\b(?:latest )?money-out (?:event|payment)\b/i, "f.mins_since_out"],
  [/\b(?:latest )?SIM swap\b/i, "f.mins_since_sim_swap"],
  [/\b(?:event )?amount\b/i, "event.amount"],
  [/\b(?:event )?rail\b/i, "event.rail"],
  [/\b(?:event )?merchant category\b/i, "event.merchant.category"],
  [/\b(?:event )?merchant country\b/i, "event.merchant.country"],
  [/\b(?:event )?biller category\b/i, "event.biller_category"],
  [/\b(?:event )?entry mode\b/i, "event.entry_mode"],
  [/\b(?:event )?reset method\b/i, "event.method"],
  [/\b(?:event )?customer segment\b|\belderly customers\b/i, "event.customer.segment"],
  [/\b(?:customer )?age band\b|\baged 60 or more\b/i, "event.customer.age_band"],
  [/\b(?:event )?event type\b|\bit'?s a transfer\b|\ba transfer\b/i, "event.type"],
  [/\b(?:event )?memo\b/i, "event.memo"]
  ,[/\bpayee bank\b/i, "event.counterparty.bank"]
];

function resolveFeature(marker, text) {
  const windowMatch = text.match(/\b(\d+)\s+minutes?\b/i);
  const n = windowMatch ? Number(windowMatch[1]) : null;
  if (marker === "__failed_login_count__") return [20, 30, 45, 60].includes(n) ? `f.failed_logins_${n}m` : `undefined.failed_logins_${n ?? "unknown"}m`;
  if (marker === "__out_count__") return [10, 15, 20, 25, 30].includes(n) ? `f.out_count_${n}m` : `undefined.out_count_${n ?? "unknown"}m`;
  if (marker === "__out_sum__") return [15, 30, 60, 90].includes(n) ? `f.out_sum_${n}m` : `undefined.out_sum_${n ?? "unknown"}m`;
  if (marker === "__card_count__") return ({ 5: "f.card_cnt_5m", 10: "f.card_count_10m", 15: "f.card_txn_15m", 30: "f.card_30m" })[n] || `undefined.card_count_${n ?? "unknown"}m`;
  if (marker === "__card_max__") return ({ 30: "f.card_max_30m", 120: "f.card_max_120m" })[n] || `undefined.card_max_${n ?? "unknown"}m`;
  if (marker === "__cash_count__") {
    if (/same customer/i.test(text) && n === 60) return "f.cash_count_60m";
    if (n === 10) return "f.cashouts_10m";
    return `undefined.cashouts_${n ?? "unknown"}m`;
  }
  if (marker === "__bill_count__") return n === 20 ? "f.bills_20m" : `undefined.bills_${n ?? "unknown"}m`;
  if (marker === "__payee_senders__") {
    if (n === 15) return "f.senders_15m";
    if (n === 30) return "f.cp_senders_30m";
    if (n === 60) return /also counts|including this event/i.test(text) ? "f.senders_to_cp_60m" : "f.payers_60m";
    return `undefined.senders_${n ?? "unknown"}m`;
  }
  if (marker === "__device_people__") return n === 60 ? "f.dev_people_60m" : `undefined.device_people_${n ?? "unknown"}m`;
  return marker;
}

function findFact(text) {
  const normalized = normalizeApostrophes(text);
  const matches = [];
  for (const [regex, fact] of FACT_PHRASES) {
    const match = regex.exec(normalized);
    if (match) matches.push({ fact: resolveFeature(fact, normalized), index: match.index, match: match[0] });
  }
  if (matches.length) {
    matches.sort((a, b) => a.index - b.index || b.match.length - a.match.length);
    return matches[0];
  }
  const unsupported = normalized.match(/\b(?:risk score|risk rating|failed logins? in the last \d+ minutes?|outgoing payments? in the last \d+ minutes?)\b/i);
  if (unsupported) {
    const slug = unsupported[0].toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
    return { fact: `undefined.${slug}`, index: unsupported.index, match: unsupported[0] };
  }
  return null;
}

function parseLeaf(text) {
  const original = text.trim().replace(/^(?:and|or|both|either)\s+/i, "").replace(/[.,;!?]+\s*$/g, "").trim();
  const direct = [
    [/\b(?:the current )?transfer is to a payee (?:they have|this customer has) never paid before\b|\bit'?s a transfer to a payee (?:they have|this customer has) never paid before\b/i, "counterparty.is_new", true],
    [/\b(?:a payee|the payee|this payee|payee) (?:they have|this customer has) never paid before\b|\b(?:transfer )?is to a payee (?:they have|this customer has) never paid before\b/i, "counterparty.is_new", true],
    [/\bit'?s a transfer\b/i, "event.type", "TRANSFER"],
    [/\belderly customers\b|\bthe customer(?:'s|’s) (?:segment is )?elderly\b|\bthe customer is elderly\b/i, "event.customer.segment", "ELDERLY"],
    [/\baged 60 or more\b/i, "event.customer.age_band", "60+"],
    [/\banalysts (?:have )?confirmed (?:(?:this|the) )?payee as a fraudster\b/i, "counterparty.confirmed_fraud", true],
    [/\b(?:event )?(?:geo|location) (?:exactly )?(?:is|equals|matches) (?:the )?(?:customer's|customer’s) (?:home|usual (?:city|location))\b/i, "txn.geo_is_home", true]
  ];
  for (const [pattern, fact, value] of direct) {
    if (pattern.test(original)) return { fact, op: "eq", value };
  }
  const sentBy = original.match(/\b(?:the )?transfer rail is sent by\s+(NPSB|BEFTN|RTGS|INTERNAL)\b/i);
  if (sentBy) return { fact: "event.rail", op: "eq", value: sentBy[1].toUpperCase() };
  const missing = original.match(/(.+?)\s+is missing or null$/i);
  if (missing) {
    const found = findFact(missing[1]);
    return found ? { fact: found.fact, op: "is_missing", value: null } : null;
  }

  const embeddedThreshold = original.match(/(-?\d+)\s+(or more|or less)\b/i);
  if (embeddedThreshold) {
    const found = findFact(original);
    if (found) return {
      fact: found.fact,
      op: embeddedThreshold[2].toLowerCase() === "or more" ? "gte" : "lte",
      value: Number(embeddedThreshold[1])
    };
  }

  const leadingBoundary = original.match(/\b(at least|no more than|more than|less than)\s+(-?\d+)\b/i);
  if (leadingBoundary) {
    const found = findFact(original);
    if (found) {
      const op = /^at least$/i.test(leadingBoundary[1]) ? "gte"
        : /^no more than$/i.test(leadingBoundary[1]) ? "lte"
          : /^more than$/i.test(leadingBoundary[1]) ? "gt" : "lt";
      return { fact: found.fact, op, value: Number(leadingBoundary[2]) };
    }
  }

  // In this language thresholds may precede the comparison phrase: “swapped 60
  // minutes ago or less”, “failed 2 or more times”, “amount 50000 Taka or more”.
  const trailingBoundary = original.match(/^(.*?)\s+(?:is\s+)?(-?\d+)(?:\s+(?:taka|minutes?(?:\s+ago)?|(?:calendar\s+)?days?(?:\s+ago)?|times?))?\s+(or more|or less|at least|no more than|more than|less than)$/i);
  if (trailingBoundary) {
    const found = findFact(trailingBoundary[1]);
    if (!found) return null;
    const op = /^(?:or more|at least)$/i.test(trailingBoundary[3]) ? "gte"
      : /^(?:or less|no more than)$/i.test(trailingBoundary[3]) ? "lte"
        : /^more than$/i.test(trailingBoundary[3]) ? "gt" : "lt";
    return { fact: found.fact, op, value: Number(trailingBoundary[2]) };
  }

  let opMatch = original.match(/\b(is not equal to|is something other than)\b/i);
  let op = opMatch ? "neq" : null;
  if (!opMatch) {
    opMatch = original.match(/\b(at least|or more)\b/i); if (opMatch) op = "gte";
  }
  if (!opMatch) { opMatch = original.match(/\b(no more than|or less)\b/i); if (opMatch) op = "lte"; }
  if (!opMatch) { opMatch = original.match(/\b(more than|greater than)\b/i); if (opMatch) op = "gt"; }
  if (!opMatch) { opMatch = original.match(/\b(less than|fewer than)\b/i); if (opMatch) op = "lt"; }
  if (!opMatch) { opMatch = original.match(/\b(is\s+equal to|is\s+sent by|equals|equal to)\b/i); if (opMatch) op = "eq"; }
  if (!opMatch) { opMatch = original.match(/\bis\b/i); if (opMatch) op = "eq"; }
  if (!opMatch) return null;

  const left = original.slice(0, opMatch.index);
  const right = original.slice(opMatch.index + opMatch[0].length).trim();
  const found = findFact(left);
  if (!found) return null;
  if (/\b(?:one of|none of)\b/i.test(opMatch[0])) return null;
  const tail = normalizeApostrophes(right).replace(/\b(?:taka|times?|minutes?|days?)\b/gi, " ").trim();
  const literal = parseTypedLiteral(tail);
  if (!literal.ok) return null;
  return { fact: found.fact, op, value: literal.value };
}

function parseList(text, op) {
  const empty = /empty list of (?:values|items)/i.test(text);
  if (empty) return [];
  const values = quotedValues(text);
  if (values.length) return values;
  const segment = text.replace(/^.*?(?:is one of|is none of)(?: these)?\s*:?\s*/i, "").replace(/[.!?]+\s*$/g, "");
  const parts = segment.split(/\s*,\s*|\s+and\s+/i).filter(Boolean);
  const parsed = parts.map(parseTypedLiteral);
  return parsed.length && parsed.every((item) => item.ok) ? parsed.map((item) => item.value) : null;
}

function parseCondition(source, depth = 1) {
  if (depth > 6) return null;
  let text = cleanCondition(source);
  if (!text) return null;
  text = text.replace(/^\(+|\)+$/g, "").trim();

  const negation = text.match(/^it is not the case that\s+(.+)$/i);
  if (negation) {
    const childText = negation[1].replace(/^\(|\)$/g, "").trim();
    const child = parseCondition(childText, depth + 1);
    return child ? { not: child } : null;
  }
  const grouped = text.match(/^(both|either)\s+(.+)$/i);
  if (grouped) {
    const isAll = grouped[1].toLowerCase() === "both";
    const pieces = splitTopLevel(grouped[2], isAll ? /\s+and\s+/gi : /\s+or\s+(?!more\b|less\b)/gi);
    if (!pieces) return null;
    const children = pieces.map((part) => parseCondition(part, depth + 1));
    return children.every(Boolean) ? { [isAll ? "all" : "any"]: children } : null;
  }
  const forced = text.match(/^(all of these|any one of these)\s*:\s*(.*)$/i);
  if (forced) {
    const isAll = /^all/i.test(forced[1]);
    const body = forced[2].replace(/,?\s*which is (?:always|never) true\s*$/i, "").trim();
    if (!body) return { [isAll ? "all" : "any"]: [] };
    const pieces = splitTopLevel(body, /\s*,\s*|\s+and\s+|\s+or\s+/gi);
    if (!pieces) return null;
    const children = pieces.map((part) => parseCondition(part, depth + 1));
    return children.every(Boolean) ? { [isAll ? "all" : "any"]: children } : null;
  }
  const emptyGroup = text.match(/^(all|any) of an empty list of conditions?(?: are met)?, which is (always|never) true$/i);
  if (emptyGroup) return { [emptyGroup[1].toLowerCase()]: [] };
  const emptyValues = text.match(/^(.+?)\s+is one of an empty list of values, which is never true$/i);
  if (emptyValues) {
    const found = findFact(emptyValues[1]);
    return found ? { fact: found.fact, op: "in", value: [] } : null;
  }

  // Resolve explicit OR subexpressions before conjunctions. The desk never uses
  // bare ambiguous boolean prose; an OR is introduced with “either”.
  const eitherAt = text.match(/\beither\s+/i);
  if (eitherAt) {
    const prefix = text.slice(0, eitherAt.index).replace(/(?:and\s+on top of both of those|and|,)\s*$/i, "").trim();
    const suffix = text.slice(eitherAt.index + eitherAt[0].length).trim();
    const orParts = splitTopLevel(suffix, /\s+or\s+(?!more\b|less\b)/gi);
    if (orParts && orParts.length >= 2) {
      const left = parseCondition(orParts[0], depth + 1);
      const rightText = orParts.slice(1).join(" or ");
      const right = parseCondition(rightText, depth + 1);
      if (!left || !right) return null;
      const any = { any: [left, right] };
      if (!prefix) return any;
      const before = parseCondition(prefix, depth + 1);
      return before ? { all: [...(Array.isArray(before.all) ? before.all : [before]), any] } : null;
    }
  }

  // Plain “A and B” and “A, B, and C” are unambiguous in the published desk
  // conventions. Explicit “either” clauses are parsed recursively as a child.
  const conjunction = splitTopLevel(text, /\s*,\s*(?:and\s+)?|\s+and\s+/gi);
  if (conjunction && conjunction.length > 1) {
    const normalizedParts = conjunction.map((part) => part.replace(/^on top of both of those\s+/i, "").trim());
    const children = normalizedParts.map((part) => parseCondition(part, depth + 1));
    return children.every(Boolean) ? { all: children } : null;
  }

  // Enumerated lists are parsed before ordinary comparisons so conjunctions inside them stay data.
  const listMatch = text.match(/^(.+?)\s+is (one of|none of)(?: these)?\s*:?\s*(.*)$/i);
  if (listMatch) {
    const found = findFact(listMatch[1]);
    const values = parseList(text, listMatch[2].toLowerCase() === "one of" ? "in" : "not_in");
    if (!found || !values) return null;
    return { fact: found.fact, op: listMatch[2].toLowerCase() === "one of" ? "in" : "not_in", value: values };
  }
  const contains = text.match(/^(.+?)\s+contains any of these, ignoring case\s*:?\s*(.*)$/i);
  if (contains) {
    const found = findFact(contains[1]);
    const values = parseList(contains[2], "contains_any");
    if (!found || !values || !values.every((v) => typeof v === "string")) return null;
    return { fact: found.fact, op: "contains_any", value: values };
  }

  const result = parseLeaf(text);
  return result || null;
}

function conditionPart(text) {
  const normalized = normalizeApostrophes(String(text)).trim();
  const masked = outsideQuotes(normalized);
  const ifThen = masked.match(/^\s*if\s+([\s\S]+?)\s*,?\s+then\s+/i);
  if (ifThen) return cleanCondition(normalized.slice(ifThen.index + ifThen[0].indexOf(ifThen[1]), ifThen.index + ifThen[0].length - (ifThen[0].match(/\s+then\s+$/i)?.[0].length || 0)));
  const when = masked.match(/\bwhen\b/i);
  if (when) {
    let tail = normalized.slice(when.index + when[0].length).trim();
    tail = tail.replace(/\b(?:once that matches?|when this matches?)\b[\s\S]*$/i, "");
    tail = tail.replace(/\b(?:decline it|hold it|approve it)\b[\s\S]*$/i, "");
    tail = tail.replace(/,?\s+and (?:do not|don't) check any further rules\b[\s\S]*$/i, "");
    tail = tail.replace(/,?\s+and keep checking the rest\b[\s\S]*$/i, "");
    tail = tail.replace(/,?\s+(?:and\s+)?(?:do not|don't) check any further rules\b[\s\S]*$/i, "");
    return cleanCondition(tail);
  }
  const ifStart = masked.match(/^\s*if\s+/i);
  if (ifStart) {
    let tail = normalized.slice(ifStart[0].length);
    const decision = outsideQuotes(tail).match(/\b(?:approve it|hold it(?: for the analysts)?|decline it)\b/i);
    if (decision) tail = tail.slice(0, decision.index).replace(/[,;\s]+$/, "");
    return cleanCondition(tail);
  }
  const outcome = outsideQuotes(normalized).match(/\b(?:approve it|hold it(?: for the analysts)?|decline it)\b/i);
  if (outcome) return cleanCondition(normalized.slice(0, outcome.index).replace(/[,;\s]+$/, ""));
  return cleanCondition(normalized);
}

function compileRule(text) {
  const outcome = extractOutcome(text);
  if (!outcome) return null;
  let condition = conditionPart(text);
  condition = condition.replace(/^\s*:\s*/, "").trim();
  // In outcome-first phrasing, the condition starts after “when”; the first clause may name its group.
  const outside = outsideQuotes(normalizeApostrophes(text));
  const whenMatch = outside.match(/\bwhen\b/i);
  if (whenMatch) condition = cleanCondition(normalizeApostrophes(text).slice(whenMatch.index + whenMatch[0].length)
    .replace(/\bonce that matches?[\s\S]*$/i, "")
    .replace(/,?\s+and keep checking the rest\b[\s\S]*$/i, "")
    .replace(/,?\s+(?:and\s+)?(?:do not|don't) check any further rules\b[\s\S]*$/i, ""));
  const parsed = parseCondition(condition);
  if (!parsed) return null;
  return { when: parsed, then: { decision: outcome.decision, reason: outcome.reason, freeze: outcome.freeze }, stop: outcome.stop };
}

module.exports = { extractOutcome, compileRule, parseCondition, conditionPart, parseLeaf, splitTopLevel, FEATURES, KEYWORDS: Object.keys(DEFINITIONS) };
