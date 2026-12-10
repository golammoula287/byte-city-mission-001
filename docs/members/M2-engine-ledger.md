# M2: Engine, Ledger, Pipeline (integration owner)

**Branch:** `m2-engine` · **Owns:** `src/engine.js`, `src/ledger.js`, `test/engine.test.js`, `test/nights/*.json`
**Scoring dimensions you carry:** Ledger (10), Consequences/Taka (12), Concurrency (12, shared with M1), and Rule engine (14, shared with M3/M4).
**Assigned to: Arif (`arifshekhk8`), team leader.** You also review and merge every PR into `main` (checklist: `docs/PLAN.md` §7), run the integration (Phase 2), own the final deploy, and submit the form.

## Your plan

| Time | Task |
|---|---|
| 19:10 – 19:55 | `engine.js` + `ledger.js` using **fake** compiler/facts/evaluator (hard-code the Night 0 compiled rules from Rule Language §1.7) |
| 19:55 – 20:15 | `test/engine.test.js` + 3–4 hand-made nights in `test/nights/` (format of `docs/spec/night0.json`) |
| 20:15 – 20:45 | **Integration:** review and merge M1 → M3 → M4 → M2 PRs, swap fakes for real modules, Night 0 replay to 100 % |
| 20:45 – 21:05 | Run all nights live, triage failures to the owners. **P1:** A4 ledger invariant checker |
| 21:05 – 21:30 | **P2:** A5 explanation from trace, A6 `snapshot()`, A8 README and video script; record the video |
| 21:30 – 21:40 | Feature freeze, final review and merge, final deploy with Golam, submit the form right after verification |

## Done when
- [ ] The 7-step pipeline matches Statement §10.2 exactly, including the "steps 5–7 always follow step 4" rule
- [ ] HOLD reserve, release and capture, INTERNAL credits, freeze, capacity per Dhaka hour, and confirmed-fraud payees are all tested
- [ ] Hand-made nights cover each mechanic, with expected answers computed by hand from the spec
- [ ] `main` passes `npm test` and the Night 0 replay at 21:40

---

## Master prompt (paste everything below into your AI coding tool, opened at the repo root)

```text
You are working in the repo "byte-city-mission-001", a Node.js (>=18, CommonJS, node:test) service for the RUET CSE Fest
"Night Watch" contest: a real-time bank fraud rule engine. A grader streams events to POST /decide and compares every response
field by field. Correctness against the spec is everything. Code freeze 21:40 BST today.

FIRST read, in full: docs/PLAN.md, docs/ANALYSIS.md (its decision log section 7 is BINDING), docs/CONTRACTS.md, docs/spec/problem_statement.txt sections 7, 8, 10 and 11,
docs/spec/rule_language.txt sections 1.1-1.3, 1.7 (the R-2 example) and 1.8, and docs/spec/night0.json.
Those documents are the source of truth. If anything below conflicts with them, they win.

I am M2. I own ONLY: src/engine.js, src/ledger.js, test/engine.test.js, test/nights/*.json. Do not edit other files.
Code against docs/CONTRACTS.md exactly. Until M3/M4 merge, use small local fakes in the tests (e.g. a hand-written compiled
ruleset equal to the R-2 example in Rule Language §1.7), never by editing their files.

GIT RULES (strict):
- Work ONLY on branch m2-engine: `git fetch origin && git switch -c m2-engine origin/main`. Push ONLY to m2-engine
  (`git push -u origin m2-engine`). NEVER push your own code straight to main; it goes in through a Pull Request like
  everyone else's. To get teammates' merged work: `git fetch origin && git merge origin/main`.
- As the leader you are the only one who merges Pull Requests into main (on GitHub). At 19:40 merge everyone's first PRs and
  run the first end-to-end Night 0 on main; after that merge small PRs as they come (incremental integration).
- Run `git config core.hooksPath .githooks` once.
- NEVER add "Co-Authored-By", "Generated with ...", or any AI attribution to commits or PR text.
- When merging PRs on GitHub use "Create a merge commit" or "Rebase and merge", never "Squash and merge".
- Small commits, imperative messages, push often.

IMPLEMENT (engine.js; ledger.js holds the balance/hold/capacity helpers):

startNight(event)  // SESSION_START
- Build the Night object from CONTRACTS §2: balance map from config.accounts (opening balances), accounts set,
  frozen = empty, holds, holdsUsed, confirmedFraud, history = [], decisions = new Map().
- defaultOutcome = config.rules.default. ruleset = await compileRuleset(config.rules).
- null -> return { night, status: 422, body: {error:"COMPILATION_FAILED"} }: the night still exists with its accounts but NO
  rules; every later event that reaches the rule engine gets defaultOutcome. Otherwise ACK.
- Append the event to history.

ATOMIC COMMIT RULE (CONTRACTS section 7): in startNight/processEvent every `await` (only the compile) happens BEFORE the first
state change. Then: (1) compute everything (facts, evaluation, capacity, freeze, new balances) WITHOUT touching night;
(2) apply all mutations together in one synchronous block (balances, holds, holdsUsed, frozen, confirmedFraud, ruleset,
history, decisions); (3) return. No await, no callback and nothing that can throw between the first and last mutation, so
an exception can never leave a half-applied debit. facts.js and evaluator.js only READ night; only engine.js/ledger.js write.

processEvent(night, event), called strictly in seq order, once per seq:
- RULES_UPDATE: compiled = await compileRuleset(event.rules). Success -> night.ruleset = compiled, night.defaultOutcome =
  event.rules.default, ACK. Failure -> keep the previous ruleset AND default, answer 422 {"error":"COMPILATION_FAILED"}.
- SESSION_END, LOGIN, SIM_SWAP, DEVICE_CHANGE, PASSWORD_RESET, BENEFICIARY_ADD -> plain ACK:
  {"decision":"ACK","reason_codes":["NONE"],"matched_rules":[],"actions":[]}
- ANALYST_VERDICT (plain ACK always). Look up night.decisions.get(event.ref_seq):
  * hold states: OPEN -> RELEASED (FRAUD) or OPEN -> CAPTURED (LEGIT); a hold leaves OPEN at most once.
  * if it exists, its decision was HOLD and the hold is OPEN: FRAUD -> RELEASED (balance += amount);
    LEGIT -> CAPTURED (money stays debited; if it was an INTERNAL transfer credit the receiving A- account now, even if
    that account is frozen). A second verdict on a RELEASED/CAPTURED hold does nothing.
  * any other case (not a HOLD, already resolved, never processed, given up, a future seq, not a money event) -> no money effect.
  * FRAUD on a referenced event of type TRANSFER (whatever we decided) -> confirmedFraud.add(that event's counterparty.account_id).
    A repeated verdict changes nothing more.
- Money in (SALARY_CREDIT, REMITTANCE_IN): credit, even into a frozen account. Body: decision APPROVE, reason_codes ["NONE"],
  matched_rules [], actions [], balance_after, facts {}, explanation.
- Money out (TRANSFER, MFS_CASHOUT, CARD_TXN, BILL_PAY), pipeline in this exact order:
  2. account frozen -> DECLINE ["ACCOUNT_FROZEN"], matched [], actions [], facts {}.
  3. available balance < amount -> DECLINE ["INSUFFICIENT_FUNDS"], matched [], actions [], facts {}.
  4. Rule engine. get = k => facts.getFact(night, event, k).
     If night.ruleset is null: decision/reason from defaultOutcome, matched [], facts {}.
     Else: keys = evaluator.factKeywords(night.ruleset); facts = facts.computeFacts(night, event, keys);
     r = evaluator.evaluate(night.ruleset, get) -> decision, reasons, matched ids.
     IMPORTANT: compute facts and evaluate BEFORE applying any money effect and BEFORE pushing this event to history.
  5. Hold capacity: if decision is HOLD and holdsUsed[ts.slice(0,13)] >= config.hold_capacity_per_hour -> decision APPROVE,
     reason_codes ["HOLD_CAPACITY_EXCEEDED"], matched_rules unchanged, facts unchanged.
  6. Freeze: if the FINAL decision is DECLINE and any matched rule has then.decision DECLINE and then.freeze true ->
     actions [{"type":"FREEZE","account_id": event.account_id}] and freeze the account for the rest of the night. Else actions [].
  7. Apply: APPROVE -> debit (INTERNAL: also credit counterparty.account_id immediately). HOLD -> reserve (debit the available
     balance, store holds[seq] = {accountId, amount, toAccount: INTERNAL ? counterparty.account_id : null, state:"OPEN"},
     holdsUsed[hour]++). DECLINE -> nothing. balance_after = available balance of event.account_id after this.
  Steps 5-7 always follow step 4. The default decision can itself be HOLD or DECLINE: capacity and freeze rules still apply
  (no matched rule means no freeze).
- After deciding ANY valid event: night.decisions.set(seq, {type, decision, event}) and night.history.push({seq, type,
  tsMs: Date.parse(ts), event}). History includes declined events, non-money events, everything valid and new.
- explanation (money events only, not graded but required), e.g.
  "HOLD by R-ATO-03 (ACCOUNT_TAKEOVER); facts: f.mins_since_sim_swap=15, counterparty.is_new=true".
- Return { status: 200, body }. Field names exactly: decision, reason_codes, matched_rules, actions, balance_after, facts,
  explanation. Integers stay integers.

TESTS: test/engine.test.js with node:test (Night 0 sequence gives the exact expected body of seq 6: HOLD, ["ACCOUNT_TAKEOVER"],
["R-ATO-03"], balance_after 65000), plus one test per mechanic: insufficient funds, frozen account declines but credits still land,
freeze action, capacity exceeded within one hour and fresh capacity next hour, FRAUD release, LEGIT capture with INTERNAL credit,
verdict on non-HOLD (no effect), repeated verdict (no second effect), INTERNAL approve credits receiver at once and INTERNAL
hold credits receiver only after LEGIT, capacity across midnight (23:xx vs 00:xx on the next date are different hours),
confirmed_fraud set after FRAUD on a TRANSFER, failed SESSION_START compile -> default, failed RULES_UPDATE keeps the old rules,
and an exception thrown by a fake evaluator leaves balances untouched.

NIGHTS: write 3-4 files in test/nights/ in the exact format of docs/spec/night0.json (deliveries with event, wave, status, body).
Compute every expected body BY HAND from the spec, with simple rules written in the desk's English style (Rule Language §1.7).
Cover: ledger + holds + verdicts; capacity; freeze then later declines; duplicates and an out-of-order wave.

ADVANCED (only after the core passes; they must NEVER change a graded field). See docs/PLAN.md section 9:
A4 (P1) ledger invariant: keep per-account counters (opening, credits, debits incl. captured holds, open holds). After every
   event assert available == opening + credits - debits - openHolds. Throw in tests (NODE_ENV=test), console.warn in prod.
A5 (P2) explain(decision, reasons, trace, facts): build the explanation from the evaluator trace, e.g.
   "HOLD by R-ATO-03 (ACCOUNT_TAKEOVER): f.failed_logins_45m=2 >= 2 true, f.mins_since_sim_swap=15 <= 60 true".
   For system codes: "DECLINE: available balance 500 < amount 900 (INSUFFICIENT_FUNDS)", "APPROVE: rules said HOLD but
   this hour's analyst capacity (5) is used up". Faithful to what happened; never invent reasons.
A6 (P2) snapshot(night) -> plain JSON (Maps/Sets converted) for GET /debug/sessions/:id.
A8 (P2) README: architecture diagram (from PLAN section 3), decision log summary (ANALYSIS section 7), credits, AI tools,
   how to run tests/replay/chaos. A 3-minute video script: problem, architecture, live Night 0 replay 100 %, /debug state,
   /debug/compile turning English into rules, /metrics, how we resolved the spec gaps.

When done with a task, run `npm test`, commit, push to m2-engine, and summarise what changed and what is left.
```

## Integration checklist (20:15)
1. Merge order: M1 (skeleton and sessions) → M3 → M4 → M2. Resolve conflicts in owners' favour.
2. `npm install && npm test`
3. `PORT=3000 npm start` and in another terminal `node test/replay.js docs/spec/night0.json`
4. Then every `test/nights/*.json`. Send each failure to its owner with seq, field, expected and actual values.
