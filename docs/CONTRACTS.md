# Night Watch — Module Contracts (frozen interfaces)

Everyone codes against these exact names and shapes so the four modules plug together at 20:15 without rework.
CommonJS everywhere (`module.exports = { ... }`). Integers are plain JS numbers.
"Missing" inside the engine is `undefined`; in the JSON `facts` output it is written as `null`.

## 1. Files and owners

```
src/
  server.js            M1  node:http server: GET /health, POST /decide (exports the server, like now)
  validate.js          M1  validateEvent(obj) → null | { status: 400, error }
  canonical.js         M1  canonical(obj) → string (sorted keys, received_at removed) for payload comparison
  sessions.js          M1  ordering, duplicates, gap timeout, stale, mismatch; calls engine
  engine.js            M2  startNight(event) / processEvent(night, event)
  ledger.js            M2  balances, holds, capacity, freezes (helpers used by engine.js)
  keywords.js          M3  the keyword table as data
  facts.js             M3  getFact / computeFacts
  evaluator.js         M3  evalCondition / evaluate / combine / factKeywords
  compiler/index.js    M4  compileRuleset(raw) (memoized)
  compiler/llm.js      M4  Groq API call(s)
  compiler/fallback.js M4  deterministic parser for the desk's conventions
  compiler/check.js    M4  structural validation of a compiled rule
test/
  replay.js            M1  replays a night file against a base URL and diffs every graded field
  nights/*.json        M2  extra hand-made nights in the same format as docs/spec/night0.json
  *.test.js            each member: unit tests (node --test)
```

## 2. Shapes

### Event
Exactly the JSON the grader sends (Statement §7). After `validateEvent` passes, every required field exists and has the right type.

### Compiled ruleset (M4 output → M3/M2 input)
```js
{
  version: "R-2",
  default: { decision: "APPROVE", reason: "NONE" },
  rules: [                       // sorted: priority asc, then id by code point asc (plain < compare, NOT localeCompare)
    {
      id: "R-ATO-02",
      priority: 10,
      enabled: true,             // enabled:false rules may have when:null (not compiled) — evaluator skips them
      when: Condition,
      then: { decision: "DECLINE", reason: "ACCOUNT_TAKEOVER", freeze: true },
      stop: true
    }
  ]
}
```
### Condition
```js
{ fact: "f.out_count_10m", op: "gte", value: 1 }
{ all: [Condition, ...] }  { any: [Condition, ...] }  { not: Condition }
// op ∈ eq neq gt gte lt lte in not_in contains_any is_missing
// facts not in the keyword table are allowed (the compiler writes "undefined.<slug>"); they always read as missing
```

### Night (M2 owns; others treat as read-only except where stated)
```js
{
  sessionId, config,                       // config from SESSION_START
  accounts: Set<accountId>,
  balance: Map<accountId, int>,            // AVAILABLE balance (after debits, credits, open holds)
  frozen: Set<accountId>,
  holds: Map<seq, { accountId, amount, toAccount: accountId|null, open: bool }>,
  holdsUsed: Map<"YYYY-MM-DDTHH", int>,    // final HOLDs per Dhaka hour (ts.slice(0,13))
  confirmedFraud: Set<payeeAccountId>,
  ruleset: CompiledRuleset | null,         // live compiled rules (null after failed SESSION_START compile)
  defaultOutcome: { decision, reason },    // default of the live ruleset (raw JSON default — always known)
  history: Array<{ seq, type, tsMs, event }>,  // every valid processed event, seq order, appended AFTER it is decided
  decisions: Map<seq, { type, decision, event }>  // stored decision per processed seq (for ANALYST_VERDICT)
}
```

## 3. Functions

### M1 → M2
```js
// engine.js
async startNight(event)          → { night, status, body }   // event.type === "SESSION_START"
async processEvent(night, event) → { status, body }          // every later event, called strictly in seq order, one at a time
```
- `status` is 200, or 422 for `{ error: "COMPILATION_FAILED" }` (SESSION_START / RULES_UPDATE only).
- M1 stores `{ status, body }` under the seq and replays it for duplicates.
- M1 never calls engine for invalid (400) events, duplicates, given-up or stale seqs.

### M2 → M4
```js
// compiler/index.js
async compileRuleset(raw) → CompiledRuleset | null   // null = could not compile → engine answers 422
```
- Memoized by `JSON.stringify(raw)` **and** per rule text, so calling it twice costs nothing.
- **M1 calls it early** (fire-and-forget) the moment a SESSION_START or RULES_UPDATE arrives, even if it is buffered behind a gap, so the LLM work overlaps the waiting. The engine later awaits the same memoized promise.
- Must resolve within ~6.5 s total (8 s HTTP limit). On LLM timeout/error it uses the fallback parser; only if that also fails, `null`.
- Disabled rules need not be compiled (`when: null`).

### M2 → M3
```js
// facts.js
getFact(night, event, keyword)          → value | undefined     // undefined = missing
computeFacts(night, event, keywords)    → { [keyword]: value|null }
// evaluator.js
evalCondition(cond, get)                → boolean                // get = (keyword) => value|undefined
evaluate(ruleset, get)                  → { matched: [ids], matchedRules: [compiledRule], decision, reasons: [..], usedDefault: bool }
combine(matchedRules, defaultOutcome)   → { decision, reasons }  // the ONE place for the multi-match policy (PLAN §4)
factKeywords(ruleset)                   → [keyword, ...]         // read by ENABLED rules; excludes event.*; de-duplicated, first-seen order
```
- M2 calls facts/evaluator **before** applying the money effect and **before** appending the current event to `night.history` (so `account.balance` is "just before this event" and "earlier" means history).
- Features that "also count the current event" are handled inside facts.js by looking at the `event` argument.

## 4. Response bodies (built by M2, except errors by M1)

```js
// non-money events (and RULES_UPDATE / SESSION_START success)
{ decision: "ACK", reason_codes: ["NONE"], matched_rules: [], actions: [] }

// money event
{ decision, reason_codes, matched_rules, actions, balance_after, facts, explanation }
//  - facts: {} for money-in and for steps 2/3 (frozen / insufficient funds)
//  - explanation (not graded) e.g. "HOLD by R-ATO-03 (ACCOUNT_TAKEOVER); facts: f.mins_since_sim_swap=15, ..."

// errors
400 { error: "MALFORMED_JSON" | "MISSING_FIELD" | "INVALID_FIELD" | "UNKNOWN_TYPE" | "UNKNOWN_SESSION" | "UNKNOWN_ACCOUNT" }
409 { error: "PAYLOAD_MISMATCH" | "STALE_SEQ" }
422 { error: "COMPILATION_FAILED" }
```

## 5. Shared constants

```js
MONEY_IN  = ["SALARY_CREDIT", "REMITTANCE_IN"]
MONEY_OUT = ["TRANSFER", "MFS_CASHOUT", "CARD_TXN", "BILL_PAY"]
EVENT_TYPES = ["ANALYST_VERDICT","BENEFICIARY_ADD","BILL_PAY","CARD_TXN","DEVICE_CHANGE","LOGIN","MFS_CASHOUT",
               "PASSWORD_RESET","REMITTANCE_IN","RULES_UPDATE","SALARY_CREDIT","SESSION_END","SESSION_START",
               "SIM_SWAP","TRANSFER"]
```
M3 exports these from `src/keywords.js`. M1 creates that file in the Phase 0 skeleton PR (from `m1-http`, merged by the leader) with just these three arrays, so everyone can import them immediately.

## 6. Additions for the advanced features (additive only; nothing above changes)

```js
// evaluator.js (M3): evaluate() ALSO returns a trace (A5)
evaluate(ruleset, get) → { matched, matchedRules, decision, reasons, usedDefault,
                           trace: [ { id, matched: bool, leaves: [ { fact, op, value, actual, result: bool } ] } ] }
// actual = the fact value read (undefined → null). Only rules that were evaluated appear (stop ends the list).

// engine.js (M2)
snapshot(night) → plain JSON { sessionId, balances, frozen, holds, holdsUsed, confirmedFraud, ruleset, history, decisions }  // A6
explain(decision, reasons, trace, facts) → string                                                                        // A5

// compiler/index.js (M4)
getStats() → { cacheHits, llm, fallback, agreed, adjudicated, failed, rateLimited, p95ms }   // A2, A7
compileDebug(raw) → { compiled, perRule: [ { id, source: "cache"|"agreed"|"llm"|"fallback"|"adjudicated", ms } ] }  // A6

// sessions.js (M1)
getNight(sessionId) → night | undefined   // for /debug only
```

Debug routes (A6) and `/metrics` (A7) are served by `server.js`. `/debug/*` answers 404 unless env `DEBUG_TOKEN` is set
and the request header `x-debug-token` matches it. None of these change `/decide` answers.

Env vars: `PORT`, `GROQ_API_KEYS` (comma-separated, rotated on 429; `GROQ_API_KEY` also accepted), `GROQ_MODEL`,
`DEBUG_TOKEN` (optional).
