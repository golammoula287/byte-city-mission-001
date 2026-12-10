# Night Watch: Full Problem Analysis and Decision Log

Written after reading every file of the problem pack (`docs/spec/`: Problem Statement 17 pp., Rule Language 16 pp.,
Night 0 JSON) and the contest Rulebook. All three pack files were checked byte for byte: no hidden text, attachments, images
or zip comments, so the text in `docs/spec/*.txt` is complete.

**Organizers' answer to our clarification request:** "Find out yourselves, it is part of the problem." §7 below is our
reasoned answer for every gap in the spec. **Everyone implements §7 exactly.**

---

## 1. How we are scored (where the marks are)

| Dimension | Marks | What decides it | Owner |
|---|---|---|---|
| Facts & features | 18 | every value in `facts`, graded one by one | M3 |
| Rule engine | 14 | decision, reason_codes, matched_rules from the rules | M3 + M4 + M2 |
| Concurrency | 12 | rush hours: ~30 simultaneous requests, balances stay right | M1 + M2 |
| Out-of-order handling | 12 | waves delivered out of order, gap timeout, stale | M1 |
| Consequences (Taka) | 12 | our Taka saved ÷ a correct service's, per fraud night | everyone (= be exact) |
| Ledger | 10 | balance_after, holds, verdicts, freezes | M2 |
| Idempotency | 9 | duplicates answered with exactly the first answer | M1 |
| Validation | 7 | 400/409 status + error code | M1 |
| Isolation | 6 | parallel nights never mix | M1 |

- **Graded against our own night:** after a wrong answer the night "goes a different way" (`"path": "main"` in Night 0 =
  the branch a correct service takes). One mistake is not counted again on every later event, but a let-through attack
  returns later in the night ("the crew comes back").
- **Taka:** `Saved = fraud Taka held/declined − 1.5 × legit Taka held/declined`. Applying the official rules **exactly**
  scores 1.0 even where they hold an honest customer. Night 0 proves it: `night_taka: null` (no fraud that night) and
  `saved_reference: −22500 = −1.5 × 15000`, so the held 15,000 transfer was legitimate, and holding it is still the expected answer.
  **Never add "smart" fraud checks of our own; they lower the score.**
- **Selection:** total score → Taka saved → explanation video (statement §11.2). The Rulebook adds "more hidden tests
  passed, then the earlier submission". **Advanced features only help as polish and tie-break. Correctness wins the Top 40.**

## 2. Event lifecycle (what M1 must guarantee)

1. Parse → validate (400) → session known? (400 UNKNOWN_SESSION) → accounts known? (400 UNKNOWN_ACCOUNT).
   **An invalid event changes nothing, is not stored and does not take its seq's turn.** The grader may resend a valid
   event with that seq later, or never.
2. Sequencing by `seq` (1 … N; 1 = SESSION_START, sent alone, ACK awaited; N = SESSION_END).
   - Same seq + same payload again → **exactly the stored first answer** (even a stored 422, even after a RULES_UPDATE).
   - Same seq + different payload → 409 PAYLOAD_MISMATCH.
   - A seq the night already moved past without it → 409 STALE_SEQ. Late copies arrive ≥ 4 s after their slot was given up.
   - Out-of-order wave: stagger ≤ 100 ms. Lost events: give up after `config.gap_timeout_ms` (1500 ms).
3. The engine sees each valid, new event **exactly once, strictly in seq order, one at a time**. That solves the rush-hour
   races, but only together with the rules in CONTRACTS §7: a `running` guard per session, duplicates that share the
   original's result while PENDING/PROCESSING, and atomic commits. Single-threaded Node alone is not enough, because every
   `await` lets other requests run.
4. Every response is synchronous and within 8 s, including events held back behind a gap and including rule compilation.

## 3. Decision pipeline (what M2 must implement; statement §10)

Money in = SALARY_CREDIT, REMITTANCE_IN. Money out = TRANSFER, MFS_CASHOUT, CARD_TXN, BILL_PAY. Everything else is ACK.

1. Money in → credit (even into a frozen account) → APPROVE `["NONE"]`. No rules.
2. Account frozen → DECLINE `["ACCOUNT_FROZEN"]`.
3. Available balance < amount → DECLINE `["INSUFFICIENT_FUNDS"]`.
4. Rule engine (facts + rules).
5. HOLD and this Dhaka-hour's analyst capacity is used up → APPROVE `["HOLD_CAPACITY_EXCEEDED"]`, matched_rules unchanged.
6. Final DECLINE and any matched DECLINE rule has freeze → `actions: [FREEZE]`, account frozen for the rest of the night.
7. Apply money: APPROVE debits (INTERNAL also credits the receiver now), HOLD reserves, DECLINE nothing. Store under seq.

Verdicts: FRAUD on an open HOLD releases it; LEGIT captures it (INTERNAL credits the receiver then). Anything else has no
money effect. FRAUD on any processed TRANSFER marks its payee `confirmed_fraud` for every later transfer to that payee.

## 4. Rule language (what M3 + M4 must implement exactly)

- Rules sorted by priority asc, ties by id in code-point order. Disabled rules are skipped completely (they don't count
  for `facts` either). A matching rule with stop ends evaluation; a non-matching stop rule does nothing.
- Leaf `{fact, op, value}`. **Missing/null fact or type mismatch → false for every op except `is_missing`, including
  `neq` and `not_in`.** `not` flips it. Booleans are not numbers. `"7000"` ≠ `7000`. Strings exact (case-sensitive).
- `contains_any`: NFC + lower-case both sides, substring; `[]` false; `""` matches any present string.
- `in []` false, `not_in []` true (when the fact is present). `all []` true, `any []` false.
- Anything not in the keyword table reads as missing, including windows the table doesn't define (e.g. `f.out_count_45m`).
- Numbers "may exceed 32 bits": JS numbers are exact up to 2^53, far above any Taka amount, so plain numbers are safe.
  This is our documented assumption.

## 5. Facts and features (M3): traps found while reading the table

- History = valid, non-duplicate events **already processed** this night, in seq order, whatever their decision.
  Given-up, invalid and duplicate events are not in it. A feature introduced by a RULES_UPDATE still sees the whole night.
- Window `[t − W min, t]` on `ts`, both ends included. "Minutes since" = floor.
- Key comes from the **current** event. If the current event has no such field → the feature is **missing** (null), not 0.
  A past event without the key never counts. Examples:
  - `f.dev_big_60m` counts TRANSFER/MFS_CASHOUT of the same `device_id`, but **MFS_CASHOUT has no device_id**, so only
    transfers can ever count.
  - `f.card_*` on a TRANSFER → missing (no card_id). `txn.geo_is_home` on CARD_TXN/BILL_PAY → missing (no geo).
- "Current event also counts": **only** `f.agents_90m`, `f.card_max_120m`, `f.cp_senders_30m`, `f.senders_15m`,
  `f.senders_to_cp_60m`, `f.out_sum_30m_inc`. All others exclude it.
- Empty value: counts/sums/distinct = 0; max / mins_since / last_value = missing.
- Look-alike pairs with different keys: `f.cash_count_60m` (same **customer**) vs `f.cashouts_10m` (same **account**);
  `f.payers_60m` (excludes current) vs `f.senders_to_cp_60m` (includes current); `f.out_sum_30m` vs `f.out_sum_30m_inc`;
  `f.failed_25m` vs `f.failed_logins_{20,30,45,60}m`; `f.last_memo` (transfers) vs `f.last_out_memo` (transfers + cash-outs).
- Built-ins are money-out only (account.balance, txn.hour, txn.amount_pct_of_monthly_avg); `counterparty.*` TRANSFER only.
- `facts` output: every built-in and feature read by any **enabled** rule of the live ruleset, whether that rule matched or
  was reached (Night 0: R-ATO-02 did not match, but its facts are in the answer). Never `event.*`. Missing → `null`.

## 6. Night 0, worked by hand (our acceptance test)

| seq | event | what must happen |
|---|---|---|
| 1 | SESSION_START, A-113 = 80000, capacity 5, rules R-1 | ACK |
| 2 | LOGIN fail 22:40 | ACK (history) |
| 4 → 3 | wave: SIM_SWAP 23:05 arrives **before** LOGIN fail 23:03 | buffer 4, process 3 then 4, both ACK |
| 5 | RULES_UPDATE R-2 (R-ATO-02 reworded + new R-ATO-03) | ACK |
| 6 | TRANSFER 15000 NPSB to new payee X-771 at 23:20 | R-ATO-02: SIM 15 min ≤ 60 ✓, new payee ✓, (15000 ≥ 50000 ✗ or out_count_10m 0 ≥ 1 ✗) → no match. R-ATO-03: failed logins in [22:35, 23:20] = 2 ≥ 2 ✓, SIM ≤ 60 ✓ → **HOLD ACCOUNT_TAKEOVER**, capacity 0/5 → HOLD, reserve → **balance_after 65000** |
| 7 | SESSION_END | ACK |

If seq 3 were wrongly given up, `f.failed_logins_45m` = 1 → APPROVE: one ordering bug changes the money decision.

## 7. Decision log: the gaps the spec leaves open, and our answers

| # | Question | Our answer | Evidence and reasoning | Confidence |
|---|---|---|---|---|
| D1 | Several rules match with different decisions: which decision? | **Most severe wins: DECLINE > HOLD > APPROVE.** No match → default. | (a) Step 6 says "the **final** decision is DECLINE and **any matched DECLINE rule** has freeze". That only makes sense if several rules can match and one final decision is derived from all of them. (b) Step 5 says "**the rules** said HOLD", meaning the rules as a group. (c) `stop` exists for whitelist rules ("approve it … don't check any further rules"); under most-severe that's the only way an APPROVE beats a later HOLD/DECLINE, which gives stop a real job. Under first-match, stop would barely matter. (d) A fraud desk escalates; it doesn't let a later rule silently soften an earlier decline. | high |
| D2 | Which reason codes then? | **Reasons of all matched rules, in evaluation order, each code once; `NONE` dropped unless it is the only one. No match → `[default.reason]`.** | "reason_codes: **from the matched rules** … **Order matters**." Order only matters if several codes can appear, so it's a list over matched rules. "`["NONE"]` when there is nothing to report" means NONE never sits next to a real code. A repeated code adds no information, so we list it once. | medium |
| D3 | Payload comparison for duplicates | Canonical JSON (sorted keys) of the whole event **excluding `received_at`** | received_at is "delayed by the network by different amounts" and "no rule and no pipeline step uses it". A re-delivered copy can carry a different received_at and is still the same event. | high |
| D4 | Gap timer: per missing seq or per gap? | One timer per gap, started when a later seq is first buffered. When it fires, **give up every missing seq below the lowest buffered one.** | Stagger ≤ 100 ms and late copies ≥ 4 s, so at 1500 ms every in-flight event of the wave has arrived and both readings give the same answers. Per-gap avoids 1.5 s × k waits that could break the 8 s limit when k events in a row are lost. | high |
| D5 | Facts when no rules (failed SESSION_START compile) or 0 enabled rules | `{}`; decision = live default | Rule Language §1.8 + §8.2 ("facts the live rules read") | high |
| D6 | Facts for responses that never reached the rules (steps 1–3, verdicts, ACKs) | `{}` for money events, omitted for ACKs | "Responses that did not reach the rule engine may omit facts or send {}" | high |
| D7 | Unknown fact names (rule mentions something undefined) | Compile to `undefined.<slug>`, always missing, echoed as `null` | "Names that are not in the keyword table are not graded" | high |
| D8 | FRAUD verdict on a seq we never processed (lost/invalid/future) | No money effect and no confirmed_fraud (we don't know its payee) | §10.4 list of "no effect" cases | high |
| D9 | `received_at` earlier than `ts` | 400 INVALID_FIELD | "Never earlier than ts", so an impossible value | medium |
| D10 | Default decision HOLD/DECLINE with no matched rule | Capacity (step 5) applies to a default HOLD; no freeze (no matched DECLINE rule) | Steps 5–6 read "the decision", "any matched DECLINE rule" | high |
| D11 | Hold capacity hour | `ts.slice(0,13)` (ts is always +06:00 = Dhaka clock), counted only for final HOLDs; never refunded within the hour | §10.3 | high |
| D12 | One rule of a new ruleset cannot be translated | That rule becomes never-match (`any: []`); the rest of the ruleset goes live and the event gets its ACK. 422 only if nothing usable can be built. | Rule Language §1.8: "The expected answer is always the ACK, so a 422 fails that event's checks, and every later answer is graded against the correct rules." A 422 keeps the *old* ruleset live, which is wrong for every later event; a never-match rule is wrong only where that one rule would have matched. | high |

D1 and D2 live in exactly one function, `combine()` in `src/evaluator.js`, so a later change takes minutes.

## 8. Risks and how we cover them

| Risk | Impact | Cover |
|---|---|---|
| Free Render instance sleeps after 15 min idle; wake-up takes up to about a minute | first request after an idle gap can exceed 8 s; in-memory state is lost | accepted by the team: we stay on the free plan |
| Instance restarts (crash/OOM) during the 48 h | in-flight nights lose state | never crash (catch-all, input limits), small memory, clean up ended sessions |
| Groq rate limit (requests/tokens per minute) during parallel grading | rules fall back → accuracy drops | one key within the provider's terms, validated-only cache by rule text, compact prompt, concurrency cap, circuit breaker on 429, deterministic parser; paid tier if limits are too low (Meherab) |
| LLM mistranslation | silent wrong decisions and facts | deterministic parser + one Groq call, agreement check, deterministic outcome check; offline disagreement report; 30+ test cases (Meherab) |
| A failed or timed-out compile gets cached | every later night with that ruleset → 422 | never cache failures; only validated results (Meherab) |
| A duplicate arrives while its seq is still PROCESSING | processed twice → double debit | explicit seq states; duplicates await the original (Golam) |
| Gap timer fires while a slow RULES_UPDATE compiles | a valid seq is skipped | no gap timer while PROCESSING; stale-timer recheck (Golam) |
| Slow compile on RULES_UPDATE | following events time out | compile starts the moment the ruleset arrives (even buffered), one batched Groq call per ruleset, hard 6.5 s deadline, fallback |
| Nights that never send SESSION_END | memory grows over 48 h | sessions idle for 2 h are deleted (Golam) |
| Someone redeploys after 22:00 | score = 0 | auto-deploy OFF at 21:40; nobody pushes after 21:40 |
