# M3: Facts, Features, Evaluator

**Assigned to: Emon (`Emon404mon`)**

**Branch:** `m3-facts` · **Owns:** `src/keywords.js`, `src/facts.js`, `src/evaluator.js`, `test/facts.test.js`, `test/evaluator.test.js`
**Scoring dimensions you carry:** Facts & features (18, the biggest single dimension) and Rule engine (14, shared). Every value in `facts` is graded separately.

## Your plan

| Time | Task |
|---|---|
| 19:10 – 19:30 | `keywords.js`: the whole keyword table as data (event fields, built-ins, every feature with its parameters) |
| 19:30 – 19:50 | `evaluator.js` + tests (operators, missing semantics, all/any/not, stop, ordering, `combine`, `factKeywords`) |
| 19:50 – 20:15 | `facts.js` + tests: built-ins, then every feature (data-driven from `keywords.js`) |
| 20:15 – 20:45 | Integration with the leader; fix any fact mismatches from the Night 0 replay |
| 20:45 – 21:05 | Write more feature tests from ANALYSIS §5 (every look-alike pair, every missing-key case) |
| 21:05 – 21:30 | **P2:** A5 evaluation trace; read the other modules so you can explain them in a walkthrough |

## Done when
- [ ] Every keyword in Rule Language §2 is implemented. Anything else reads as missing.
- [ ] Each feature has at least one test, including the window edges (exactly W minutes back counts; W+1 doesn't) and "current event counts" vs "doesn't"
- [ ] Night 0 seq 6 facts are exact: `{"f.mins_since_sim_swap":15,"counterparty.is_new":true,"f.out_count_10m":0,"f.failed_logins_45m":2}`

---

## Master prompt (paste everything below into your AI coding tool, opened at the repo root)

```text
You are working in the repo "byte-city-mission-001", a Node.js (>=18, CommonJS, node:test) service for the RUET CSE Fest
"Night Watch" contest: a real-time bank fraud rule engine. A grader compares every response field by field, and every single
value inside "facts" is graded separately. Exactness is everything. Code freeze 21:40 BST today.

FIRST read, in full: docs/PLAN.md, docs/ANALYSIS.md (its decision log section 7 is BINDING), docs/CONTRACTS.md, and ALL of docs/spec/rule_language.txt (especially 1.3-1.6 and the
keyword table in section 2), plus docs/spec/problem_statement.txt sections 7 and 10.4, and docs/spec/night0.json.
Those documents are the source of truth. If anything below conflicts with them, they win.

I am M3. I own ONLY: src/keywords.js, src/facts.js, src/evaluator.js, test/facts.test.js, test/evaluator.test.js.
Do not edit other files. Implement the exact function names and shapes from docs/CONTRACTS.md §3. Keep the MONEY_IN /
MONEY_OUT / EVENT_TYPES exports that M1 put in keywords.js.

GIT RULES (strict):
- Work ONLY on branch m3-facts: `git fetch origin && git switch -c m3-facts origin/main`. Push ONLY to m3-facts
  (`git push -u origin m3-facts`). NEVER push to main; code reaches main only through a Pull Request merged by the leader.
  To get teammates' merged work: `git fetch origin && git merge origin/main`.
- Run `git config core.hooksPath .githooks` once.
- NEVER add "Co-Authored-By", "Generated with ...", or any AI attribution to commits or PR text.
- Small commits, imperative messages, push often. By 19:40 open or update your PR with whatever passes your own tests (first early integration, docs/PLAN.md timeline); after that, small PRs often.

1. src/keywords.js: the keyword table as DATA, so facts.js is data-driven:
   - EVENT_FIELDS: the exact event.* keywords of the table (event.type, event.amount, event.account_id, event.customer.id,
     .segment, .age_band, .account_age_days, .last_active_days, .avg_monthly_out, .home_geo, event.geo, event.device_id,
     event.rail, event.memo, event.counterparty.account_id/.bank/.name/.first_seen, event.agent_id, event.card_id,
     event.merchant.id/.category/.country, event.entry_mode, event.biller_category, event.source, event.source_country,
     event.success, event.old_device_id, event.new_device_id, event.method, event.beneficiary.account_id/.bank/.name,
     event.ref_seq, event.verdict). Any other event.* path counts as MISSING.
   - BUILTINS: account.balance, txn.hour, txn.geo_is_home, txn.amount_pct_of_monthly_avg, counterparty.is_new,
     counterparty.first_seen_days, counterparty.confirmed_fraud, counterparty.mins_since_beneficiary_add.
   - FEATURES: one entry per concrete keyword, e.g.
     { kind: "count"|"sum"|"max"|"distinct"|"mins_since"|"last_value", types: [...], key: "account_id"|"customer.id"|"card_id"|
       "device_id"|"counterparty.account_id", filter?: (ev)=>bool, windowMin?: N, includeCurrent: bool, field?: "amount"|
       "agent_id"|"account_id"|"customer.id"|"device_id"|"memo"|"method"|"new_device_id" }.
     Expand the templates: f.failed_logins_{20,30,45,60}m, f.out_count_{10,15,20,25,30}m, f.out_sum_{15,30,60,90}m ONLY.
     (f.failed_logins_10m or f.out_sum_45m etc. are NOT defined, so they read as missing.)
     Copy every row of Rule Language §2 "Features" carefully: event types, key, filter, window, whether the current event
     counts, and the value when nothing counts (0 for counts/sums/distinct, MISSING for max/mins_since/last_value).
     Watch these: f.agents_90m, f.card_max_120m, f.cp_senders_30m, f.senders_15m, f.senders_to_cp_60m, f.out_sum_30m_inc
     INCLUDE the current event if it qualifies; most others do not. f.cust_amt_60m sums TRANSFER+LOGIN (logins have no amount:
     skip). f.dev_big_60m filter amount >= 10000. f.small_card_10m filter amount <= 100. f.out_new_sum_90m filter first_seen
     missing or null. failed-login features filter success === false; f.mins_since_login filter success === true.
   - Also export MONEY_IN, MONEY_OUT, EVENT_TYPES.

2. src/facts.js
   getFact(night, event, keyword) -> value or undefined (undefined = missing). computeFacts(night, event, keywords) ->
   object with every requested keyword, missing written as null.
   - event.*: only keywords in EVENT_FIELDS; dotted path into the current event, using Object.hasOwn at every step (never
     follow inherited keys such as "__proto__" or "constructor"); absent or null -> missing; "" is present; an object or
     array value is not comparable (every op except is_missing is false).
   - account.balance: night.balance.get(event.account_id) (the available balance just before this event); money-out events only.
   - txn.hour: Number(event.ts.slice(11,13)) (ts is always +06:00 = Dhaka clock); money-out only.
   - txn.geo_is_home: event.geo === event.customer.home_geo; only money-out events that carry geo (TRANSFER, MFS_CASHOUT).
   - txn.amount_pct_of_monthly_avg: Math.floor(amount*100 / Math.max(1, avg_monthly_out)); money-out only.
   - counterparty.is_new: first_seen === null; TRANSFER only. counterparty.first_seen_days: calendar days between first_seen
     (YYYY-MM-DD) and event.ts.slice(0,10) (use Date.UTC on both dates); missing if first_seen null; TRANSFER only.
   - counterparty.confirmed_fraud: night.confirmedFraud.has(counterparty.account_id) (true/false); TRANSFER only.
   - counterparty.mins_since_beneficiary_add: floor minutes from the LATEST earlier BENEFICIARY_ADD of the same customer whose
     beneficiary.account_id === counterparty.account_id; missing if none; TRANSFER only.
   - Features over night.history (every valid processed event of this night BEFORE the current one, seq order):
     * key: read the key from the current event (account_id, customer.id, card_id, device_id, counterparty.account_id). If
       the current event has no value there -> the feature is MISSING. A past event with no value there never counts.
     * window: past event tsMs in [t - W*60000, t] where t = Date.parse(event.ts). Both ends included.
     * includeCurrent: also count the current event if its type/filter/key qualifies (it is always inside its own window).
     * distinct: number of different values, where values of different types are different (key by typeof + JSON).
     * sum/max over event.amount; events without amount are skipped. max: missing if none.
     * mins_since: Math.floor((t - latest.tsMs)/60000) from the latest qualifying earlier event; missing if none.
     * last_value: the field of the latest qualifying earlier event; missing if none or if that event lacks the field (null/absent).
   - Never compute anything not in the table; unknown keywords (e.g. "undefined.risk_score") are missing.
   - facts.js and evaluator.js are READ-ONLY: they never modify night or event (M2 owns all state changes).
   - Numbers: JS numbers are exact up to 2^53 (Number.MAX_SAFE_INTEGER). Amounts and thresholds are whole Taka, far below that;
     use plain numbers and Math.floor, and document this assumption in a comment.

3. src/evaluator.js
   - evalCondition(cond, get): leaf {fact, op, value}; v = get(fact); MISSING (undefined or null) -> false for every op
     except is_missing (true when missing or null). Types are strict: booleans are not numbers, "7000" is not 7000.
     eq/neq: same JSON type required, else false (YES, neq on a type mismatch is false). Strings compared exactly.
     gt/gte/lt/lte: both numbers (typeof "number"), else false.
     in/not_in: value is an array; elements of a different type never equal; in on [] false; not_in on [] true (if fact present).
     contains_any: fact must be a string; elements strings; compare s.normalize("NFC").toLowerCase() includes
       e.normalize("NFC").toLowerCase(); [] false; "" element matches any present string.
     {all:[]} true, {any:[]} false, {not:c} = !c. Nothing ever throws: wrap and return false on anything weird.
   - evaluate(ruleset, get): walk ruleset.rules in order (already sorted priority asc then id by code point; sort again
     defensively with plain < comparison), skip enabled === false; if when is true: push id and the rule; if rule.stop break.
     Then { decision, reasons } = combine(matchedRules, ruleset.default). Return { matched, matchedRules, decision, reasons,
     usedDefault }.
   - combine(matchedRules, def): THE ONE PLACE for the multi-match policy (docs/PLAN.md §4). No match -> {def.decision,
     [def.reason]}. Else decision = most severe of DECLINE > HOLD > APPROVE among matched; reasons = matched rules' reasons
     in evaluation order, de-duplicated, "NONE" removed unless it is the only reason. Comment it clearly so we can switch fast.
   - factKeywords(ruleset): every fact keyword read by ENABLED rules (walk all/any/not), excluding event.* keywords,
     de-duplicated in first-seen order. Includes unknown ones (they become null in the output).

TESTS (node:test): every operator incl. type mismatches and missing; nested not; stop; disabled; ordering ties by id;
every feature with window-edge cases (exactly W minutes back counts, W min + 1 s does not), includeCurrent vs not, missing key;
built-ins incl. first_seen_days across a month boundary; and Night 0 seq 6: history = seq 1-5 events,
expected facts {"f.mins_since_sim_swap":15,"counterparty.is_new":true,"f.out_count_10m":0,"f.failed_logins_45m":2}.

ADVANCED (only after the core passes; must NEVER change a graded field). See docs/PLAN.md section 9 and CONTRACTS section 6:
A5 (P2) evaluate() also returns trace: one entry per EVALUATED rule {id, matched, leaves:[{fact, op, value, actual, result}]}
   (actual = value read, undefined -> null). Collect leaves while evaluating; do not evaluate twice. Rules after a matching
   stop rule are not in the trace. M2 turns it into the explanation string.

When done with a task, run `npm test`, commit, push to m3-facts, and summarise what changed and what is left.
```
