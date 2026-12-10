# M1: HTTP, Validation, Ordering, Deploy

**Assigned to: Golam Moula (`golammoula287`)**, who also owns the Render account.

**Branch:** `m1-http` · **Owns:** `src/server.js`, `src/validate.js`, `src/canonical.js`, `src/sessions.js`, `test/replay.js`, Render deployment
**Scoring dimensions you carry:** Validation (7), Out-of-order handling (12), Idempotency (9), Isolation (6), Concurrency (12, shared with M2). That's **46 of 100 marks**.

## Your plan

| Time | Task |
|---|---|
| 19:00 – 19:10 | **Phase 0 (do this first, on your branch `m1-http`):** create every file in CONTRACTS §1 as a stub that exports the agreed function names (they can throw "not implemented"). Create `src/keywords.js` with just the three constant arrays from CONTRACTS §5. Add `groq-sdk` to package.json dependencies. Add `.env.example`. Push to `m1-http`, open a PR titled "Add project skeleton", and ask the leader to merge it right away. Tell the team when it is on `main`. |
| 19:10 – 19:35 | `validate.js` + `test/validate.test.js` (every error code, every event type) |
| 19:35 – 20:05 | `sessions.js` + `server.js` `/decide` + `test/sessions.test.js`, using a fake engine (echo ACK) so you don't wait for M2 |
| 20:05 – 20:15 | `test/replay.js` |
| 20:15 – 20:45 | Integration with the leader: run the Night 0 replay locally |
| 20:45 – 21:05 | Deploy to Render, replay against the live URL, check latency. **P1:** A3 chaos/load replayer |
| 21:05 – 21:30 | Fix bugs first. **P2:** A7 `/metrics`, A6 `/debug` routes |
| 21:30 – 21:40 | Feature freeze, final deploy with the leader, auto-deploy OFF |

## Done when
- [ ] All 400/409 codes are correct, and nothing (bad JSON, huge body, wrong types) can crash the process
- [ ] Out-of-order waves, duplicates, the gap timeout, STALE_SEQ and PAYLOAD_MISMATCH are all covered by tests
- [ ] `node test/replay.js docs/spec/night0.json --base http://localhost:3000` passes once M2/M3/M4 are merged
- [ ] The Render URL is live, `/health` returns 200, auto-deploy is turned off after the final deploy, and there is exactly 1 instance

---

## Master prompt (paste everything below into your AI coding tool, opened at the repo root)

```text
You are working in the repo "byte-city-mission-001", a Node.js (>=18, CommonJS, plain node:http, node:test) service for the
RUET CSE Fest "Night Watch" contest. A grader sends banking events to POST /decide and compares every response field by field.
Correctness against the spec is everything. Deadline: code freeze 21:40 BST today.

FIRST read, in full: docs/PLAN.md, docs/ANALYSIS.md (its decision log section 7 is BINDING), docs/CONTRACTS.md, then docs/spec/problem_statement.txt sections 5, 6, 7, 8.4 and 10,
and docs/spec/night0.json. Those documents are the source of truth. If anything below conflicts with them, they win.

I am M1. I own ONLY these files: src/server.js, src/validate.js, src/canonical.js, src/sessions.js, test/replay.js,
test/validate.test.js, test/sessions.test.js, test/server.test.js. Do not edit any other file. Code against the
interfaces in docs/CONTRACTS.md exactly (engine.startNight / engine.processEvent, compiler.compileRuleset).

GIT RULES (strict):
- Work ONLY on branch m1-http: `git fetch origin && git switch -c m1-http origin/main`. Push ONLY to m1-http
  (`git push -u origin m1-http`). NEVER push to main; code reaches main only through a Pull Request merged by the leader.
  To get teammates' merged work: `git fetch origin && git merge origin/main`.
- Run `git config core.hooksPath .githooks` once.
- NEVER add "Co-Authored-By", "Generated with ...", or any AI attribution to commit messages or PR text.
- Small commits with imperative messages. Push often. By 19:40 open or update your PR with whatever passes your own tests (first early integration, docs/PLAN.md timeline); after that, small PRs often.

TASKS
1. Phase 0 (on branch m1-http, first 10 minutes): create stubs for every file in CONTRACTS §1 exporting the agreed names; create
   src/keywords.js with MONEY_IN, MONEY_OUT, EVENT_TYPES from CONTRACTS §5; add "groq-sdk" to dependencies;
   add .env.example (GROQ_API_KEY=, GROQ_MODEL=, PORT=3000). Keep GET /health -> 200 {"status":"ok"}. Remove the "GET /" route test
   only if it gets in the way. Push to m1-http and open a PR "Add project skeleton" so the leader merges it into main at once.

2. src/validate.js: validateEvent(obj) -> null or {status:400, error}. Checks, in this order:
   - Not an object (array, null, number, string) -> MALFORMED_JSON (server.js also maps JSON.parse failure to this).
   - Envelope: session_id (string), seq (integer >= 1), type (string), ts, received_at (timestamps).
     Absent OR null -> MISSING_FIELD. Wrong type / impossible value -> INVALID_FIELD.
   - Timestamp format exactly YYYY-MM-DDTHH:MM:SS+06:00 and a real calendar date/time; received_at earlier than ts -> INVALID_FIELD.
   - type not in EVENT_TYPES -> UNKNOWN_TYPE.
   - Type-specific required fields (Statement §7.3-7.7). Absent or null -> MISSING_FIELD, wrong type -> INVALID_FIELD:
     customer block: id string, segment in [STUDENT,SALARIED,BUSINESS,ELDERLY,EXPAT_FAMILY,GENERAL],
       age_band in ["18-25","26-35","36-45","46-59","60+"], account_age_days / last_active_days / avg_monthly_out integers >= 0,
       home_geo string.
     ANALYST_VERDICT: ref_seq integer>=1, verdict in [FRAUD,LEGIT]
     BENEFICIARY_ADD: customer, beneficiary{account_id,bank,name strings}
     BILL_PAY: customer, account_id string, amount, biller_category string
     CARD_TXN: customer, account_id, amount, card_id string, merchant{id,category,country strings}, entry_mode in [ONLINE,POS]
     DEVICE_CHANGE: customer, old_device_id, new_device_id strings
     LOGIN: customer, device_id string, geo string, success boolean
     MFS_CASHOUT: customer, account_id, amount, agent_id string, geo string, memo optional
     PASSWORD_RESET: customer, device_id string, method string
     REMITTANCE_IN: customer, account_id, amount, source_country string
     RULES_UPDATE: rules object (do not validate the ruleset content)
     SALARY_CREDIT: customer, account_id, amount, source string
     SESSION_END: nothing
     SESSION_START: config{night_start, night_end timestamps; hold_capacity_per_hour integer>=0; gap_timeout_ms integer>0;
       accounts non-empty array of {account_id string, customer_id string, balance integer}; rules object}
     SIM_SWAP: customer
     TRANSFER: customer, account_id, amount, rail in [NPSB,BEFTN,RTGS,INTERNAL], device_id, geo,
       counterparty{account_id, bank, name strings, first_seen KEY REQUIRED: null or a real YYYY-MM-DD date}, memo optional
   - amount: must be an integer > 0 (booleans and strings are INVALID_FIELD, 0 and -5 and 1.5 are INVALID_FIELD).
   - memo: may be absent or null; if present and non-null it must be a string. first_seen null is allowed (exception to the null rule).
   - Unknown extra fields: ignore.
   Then, in sessions.js (it needs session state):
   - session_id has had no SESSION_START (and type != SESSION_START) -> 400 UNKNOWN_SESSION
   - money event account_id not in config.accounts, or TRANSFER rail INTERNAL whose counterparty.account_id is not in
     config.accounts -> 400 UNKNOWN_ACCOUNT
   A 400 event changes NO state, is not stored, and does not take its seq's turn.

3. src/canonical.js: canonical(obj) = JSON with keys sorted recursively and the top-level received_at removed. Two deliveries
   are "the same payload" iff canonical strings are equal.

4. src/sessions.js: a non-blocking, per-session sequencer. Every seq is in exactly ONE state:
   PENDING (admitted, waiting for its turn) -> PROCESSING (engine running) -> COMPLETED (answer stored),
   or SKIPPED (given up by the gap timer). Nothing else.
   Per session_id record:
     { config, night, gapTimeoutMs, nextSeq,
       slots: Map<seq, { state, canon, event, status, body, done: Promise, resolve }>,
       running: false,              // re-entrancy guard: at most ONE engine call per session at any time
       gapTimer: null }             // { handle, forSeq } or null
   ADMISSION of a validated event with seq s (never blocks other requests; only this request awaits):
     slot = slots.get(s)
     - slot COMPLETED: same canon -> return the stored {status, body} unchanged (even a stored 422, even after a
       RULES_UPDATE; never recompute); different canon -> 409 PAYLOAD_MISMATCH.
     - slot PENDING or PROCESSING: same canon -> `return await slot.done` (the duplicate SHARES the original execution;
       it must never be processed a second time); different canon -> 409 PAYLOAD_MISMATCH.
     - slot SKIPPED, or no slot and s < nextSeq -> 409 STALE_SEQ.
     - no slot: create a PENDING slot with a deferred promise. If it is SESSION_START or RULES_UPDATE, call
       compiler.compileRuleset(rules) now without awaiting (wrap in .catch so it can never become an unhandled rejection;
       it is memoized, the engine's later call shares it). Then schedule(); return await slot.done.
     Duplicates never call schedule() and never touch the gap timer.
   SCHEDULER (pseudocode, implement exactly):
     async function schedule(r) {
       if (r.running) return;                       // someone is already executing; they will pick up new work
       r.running = true;
       try {
         while (r.slots.get(r.nextSeq)?.state === "PENDING") {
           cancelGapTimer(r);                       // never time out a seq that is about to run / running
           const slot = r.slots.get(r.nextSeq);
           slot.state = "PROCESSING";
           const res = await runEngine(r, slot.event);   // runEngine never throws (see below)
           Object.assign(slot, { state: "COMPLETED", status: res.status, body: res.body, event: null });
           slot.resolve(res);
           r.nextSeq += 1;
         }
       } finally { r.running = false; }
       armGapTimerIfNeeded(r);
     }
     function armGapTimerIfNeeded(r) {             // a gap = some PENDING seq > nextSeq while nextSeq has no slot
       if (r.gapTimer || r.running || r.slots.has(r.nextSeq)) return;
       if (![...pendingSeqs(r)].some(q => q > r.nextSeq)) return;
       const forSeq = r.nextSeq;
       r.gapTimer = { forSeq, handle: setTimeout(() => onGapTimeout(r, forSeq), r.gapTimeoutMs) };
     }
     function onGapTimeout(r, forSeq) {
       r.gapTimer = null;
       if (r.running || r.nextSeq !== forSeq || r.slots.has(forSeq)) { schedule(r); return; }  // stale timer: recheck
       const low = Math.min(...[...pendingSeqs(r)].filter(q => q > r.nextSeq));
       if (!Number.isFinite(low)) return;           // nothing waiting any more
       for (let k = r.nextSeq; k < low; k++) r.slots.set(k, { state: "SKIPPED" });   // ANALYSIS D4: whole gap at once
       r.nextSeq = low;
       schedule(r);
     }
   (pendingSeqs(r) = the seqs whose slot state is "PENDING".)
   Timer rules: the timer starts when a later seq is waiting and nextSeq is missing; it stops when processing starts;
   it is never armed while an event is PROCESSING (e.g. a slow RULES_UPDATE compile); duplicates never reset it; it uses
   config.gap_timeout_ms (setTimeout, never event ts / received_at). A late copy of a SKIPPED seq (>= 4 s later) -> STALE_SEQ.
   runEngine(r, event): seq 1 SESSION_START -> engine.startNight(event) (store night on the record), else
   engine.processEvent(r.night, event). Wrap in try/catch: on an unexpected exception log it (no secrets) and return
   {status:200, body: plain ACK}. M2 guarantees no half-applied state (CONTRACTS section 7). Add
   process.on("uncaughtException"/"unhandledRejection") loggers so the process never exits.
   The record is created when a valid SESSION_START is admitted (nextSeq = 1, config stored, so UNKNOWN_ACCOUNT checks work
   immediately). SESSION_START again for an existing session_id: same canon -> duplicate; different -> 409 PAYLOAD_MISMATCH.
   Sessions are fully isolated and run concurrently. Delete a record 30 minutes after its SESSION_END completed, AND delete
   any record with no request for 2 hours (nights that never send SESSION_END must not pile up in memory over the 48 h
   window). One setInterval sweep every 5 minutes is enough; call .unref() on it so it never keeps the process alive.
   Use Map/Set for all state keyed by grader strings (never plain objects), and Object.hasOwn when reading JSON fields
   (validate.js too), so keys like "__proto__" are harmless.

5. src/server.js: POST /decide reads the body (limit 1 MB), JSON.parse failure -> 400 {"error":"MALFORMED_JSON"},
   then validateEvent, then sessions. Always reply with Content-Type application/json. Any other route -> 404 JSON.
   Every request must answer within 8 s (gap waits are <= 1.5 s, compile <= 6.5 s).

6. test/replay.js: `node test/replay.js <night.json> [--base http://localhost:3000]`. Read the file (format in Statement §14 and
   docs/spec/night0.json). Replace session_id with a fresh unique id per run (same for every event of that run).
   Walk the deliveries in file order:
   - wave "seq": send one request and await its response before the next.
   - a run of consecutive deliveries with wave "ooo" and the same block: this is an out-of-order wave. The FILE lists them in
     seq order (Night 0: 3 then 4) but the wave's `order` in the top-level `waves` array says how the grader sends them
     (Night 0: [4, 3]). Match the k-th ooo run to the k-th entry of waves with kind "ooo". Fire the requests in `order`
     (do NOT await one before sending the next), ~30 ms apart, then await all of them. A seq in `order` with no delivery
     in the file was dropped: skip it. A delivery listed twice is a duplicate: send both.
   - any other wave kind: send that run concurrently in file order.
   Expected answers always come from the file or from hand calculation, never from our own service. Compare status, and for 200 bodies compare
   decision, reason_codes, matched_rules, actions, balance_after (only if present in expected), and each key of facts
   separately; for errors compare the error code. Ignore explanation. Print each mismatch (seq, field, expected, got),
   then a summary "N/M checks passed", and the max response latency.

7. Tests (node:test) with a fake engine (make its processEvent async with a delay, to expose races):
   - duplicates while PENDING, while PROCESSING (fake engine sleeps 300 ms) and after COMPLETED: one engine call only,
     identical answers; duplicate after a RULES_UPDATE; duplicate of a stored 422
   - out-of-order 1,2,4,3,5 and the Night 0 wave [4,3]
   - one lost seq: given up after gap_timeout_ms, its late copy -> STALE_SEQ
   - two and three consecutive lost seqs: ONE timeout (~1.5 s), not 3 or 4.5 s
   - a slow seq (fake engine sleeps 3 s) with later seqs waiting: NOT skipped by the gap timer
   - an invalid (400) event, then a valid event with the same seq: the valid one is processed normally
   - PAYLOAD_MISMATCH against PENDING and against COMPLETED slots
   - every 400 code; two sessions interleaved; 30 concurrent requests in one session processed strictly in seq order

8. Deploy on Render (Web Service, Node, build "npm ci", start "npm start", health check path /health, env
   GROQ_API_KEY and GROQ_MODEL, instance count 1). Commit package-lock.json so versions are pinned. /health never calls Groq.
   Use the always-on paid Starter plan: a sleeping free instance fails the 8 s limit, and a monitoring ping is not an uptime
   guarantee. Do NOT set DEBUG_TOKEN on Render (debug routes stay 404 in the graded deployment). In-memory state is lost if the
   instance restarts, so nothing may crash it. After the final deploy at 21:40, turn OFF auto-deploy.

ADVANCED (only after tasks 1-8 pass; they must NEVER change a /decide answer). See docs/PLAN.md section 9:
A3 (P1) test/chaos.js: `node test/chaos.js --base URL --nights 20 --concurrency 10 --seed 42` (seeded random, reproducible). Build nights from docs/spec/night0.json and
   test/nights/*.json, give each a unique session_id, run many at once; randomly duplicate deliveries (same body), shuffle
   events inside ooo waves, add 30-request bursts. Check every answer equals the expected body, every duplicate equals the
   first answer, and print p50/p95/p99/max latency. Nothing may exceed 8 s.
A7 (P2) GET /metrics (bounded memory, never blocks /decide) -> JSON {uptimeSec, requests:{total, byType, byStatus}, latencyMs:{p50,p95,p99,max}, sessionsActive,
   compiler: compiler.getStats()}. Keep a small ring buffer of latencies, O(1) per request.
A6 (P2, local demo only) /debug routes: only if process.env.DEBUG_TOKEN is set AND header x-debug-token matches, otherwise
   404. DEBUG_TOKEN is never set on Render.
   GET /debug/sessions/:id -> engine.snapshot(sessions.getNight(id)); POST /debug/compile (body = a ruleset) ->
   compiler.compileDebug(body). Read-only; never touch session state.

When done with a task, run `npm test`, commit, push to m1-http, and summarise what changed and what is left.
```
