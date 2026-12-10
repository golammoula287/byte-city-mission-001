# Night Watch: real-time fraud rule engine

**Byte City AI Hackathon · RUET CSE Fest 2K27 · Mission 01**

Night Watch is Byte City Bank's real-time rule engine. The grader streams every event of a simulated banking night to
`POST /decide`. For each event the service:

1. puts it back in its place in the night (events arrive late, twice, out of order, or never);
2. keeps the night's state: balances, holds, freezes, analyst verdicts and the full event history;
3. turns the risk desk's **spoken-English fraud rules** into exact rules (they can be replaced mid-night) and evaluates them;
4. returns the one correct decision synchronously.

**Live service:** https://byte-city-mission-001.onrender.com

| Method | Path | Answer |
|---|---|---|
| `GET` | `/health` | `200 {"status":"ok"}` (never depends on the LLM provider) |
| `POST` | `/decide` | one event in, one decision out (Problem Statement §5–§8) |

## How we meet the marking criteria

Every graded field is checked one by one, so each of the nine dimensions maps to a concrete mechanism and a test.

| Dimension (marks) | What we built | Evidence |
|---|---|---|
| **Facts & features (18)** | The keyword table lives as data: all 49 history features with their key, window and whether the current event counts; strict JSON types; a missing fact is false for every operator except `is_missing` | `test/facts.test.js` covers every feature and window edge |
| **Rule engine (14)** | Spoken English becomes exact rules: deterministic parser first, one batched Groq call only for rules it cannot vouch for, every result validated; rule order by priority then id, `stop`, and one documented policy when several rules match | Night 0 compiles exactly as Rule Language §1.7; `test/compiler*.test.js` |
| **Concurrency (12)** | One event at a time per night, in seq order; every money change planned first, then committed in one step | 30 withdrawals of 7,000 sent at once against 100,000 → 14 approved, 16 declined, 2,000 left (live) |
| **Out-of-order handling (12)** | Per-night sequencer (pending, processing, completed, skipped); one 1.5 s timer gives up a whole gap; late copies get 409 `STALE_SEQ` | Night 0 wave [4, 3] and three lost events replayed live |
| **Consequences (12)** | The desk's rules applied exactly, with no fraud checks of our own | hand-calculated nights match field by field |
| **Ledger (10)** | Holds open once and close once (released or captured), capacity per Dhaka hour, freeze, INTERNAL credits; books re-checked after every event | `test/engine.test.js`, test night T-01 |
| **Idempotency (9)** | A duplicate gets the stored first answer, even while the original is still running; payloads compared without the network timestamp | duplicate probes, live |
| **Validation (7)** | Every 400/409 code; an invalid event changes nothing and does not use up its seq | `test/validate.test.js`, live probes |
| **Isolation (6)** | Separate state per night; idle nights swept after 2 hours | parallel-session tests |

**Live results** on https://byte-city-mission-001.onrender.com: Night 0 **7/7**, our two hand-calculated nights **28/28**, edge probes **16/16**, slowest answer 1.4 s (limit 8 s). **99 automated tests** pass.

## Quick start

```bash
npm ci
cp .env.example .env              # fill GROQ_API_KEY and GROQ_MODEL (never commit .env)
export $(grep -v '^#' .env | xargs)
npm start                         # http://localhost:3000 (PORT to change)
```

| Variable | Required | Meaning |
|---|---|---|
| `GROQ_API_KEY` | for LLM compilation | Groq API key. Without it the deterministic parser compiles alone. |
| `GROQ_MODEL` | for LLM compilation | Groq model id used to translate rule texts |
| `PORT` | no | HTTP port, default 3000 |
| `COMPILER_ADJUDICATE` | no | `1` enables one bounded adjudication call when parser and LLM disagree (off by default) |

## Tests

```bash
npm test                                                     # 99 unit + integration tests, offline
node test/replay.js docs/spec/night0.json                    # replay a night against localhost
node test/replay.js test/nights/T-01-ledger-verdicts-freeze.json --base https://byte-city-mission-001.onrender.com
COMPILER_BENCHMARK=1 node test/compiler/run.js             # live accuracy benchmark (reads GROQ_* from .env)
# PowerShell: $env:COMPILER_BENCHMARK='1'; node test/compiler/run.js
```

`test/replay.js` sends deliveries the way the grader does: sequential waves one by one, out-of-order waves concurrently in
the wave's `order`. It compares the status and every graded field, and reports latency.

**Independent expected answers.** The Night 0 answers come from the organizers. The nights in `test/nights/` were
calculated **by hand from the specification**, never by running our service. `test/integration.test.js` replays all of
them through the real engine, facts and evaluator with independently hand-translated rules. Current result: Night 0,
T-01 and T-02 pass 35/35 deliveries over HTTP.

## Architecture

One Node.js process (CommonJS, built-in `node:http`), state in memory, a single instance.

```
POST /decide
  server.js     read body (1 MB limit) → JSON → validate.js (400 errors)
  sessions.js   per-session sequencer: PENDING → PROCESSING → COMPLETED / SKIPPED
                • out-of-order events wait for their turn; one engine call per session at a time
                • duplicates share the original result (even while it is still running)
                • changed payload → 409 PAYLOAD_MISMATCH; given-up seq → 409 STALE_SEQ
                • one gap timer per gap (config.gap_timeout_ms) gives up every missing seq at once
  engine.js     the bank pipeline (Statement §10.2) ─┬─ compiler/     English → exact rules (from arrival, 6.5 s budget)
  ledger.js     balances, holds, capacity, freezes   ├─ facts.js      built-in facts and the 49 history features
                                                      └─ evaluator.js  conditions, rule order, stop, combine()
```

| Module | Responsibility | Owner |
|---|---|---|
| `server.js`, `validate.js`, `canonical.js`, `sessions.js`, `test/replay.js` | HTTP, validation, ordering, idempotency, deployment | Golam |
| `engine.js`, `ledger.js`, `test/nights/` | decision pipeline, ledger, verdicts, integration | Arif |
| `keywords.js`, `facts.js`, `evaluator.js` | keyword table, facts and features, rule evaluation | Emon |
| `compiler/` | spoken English → validated rule trees | Meherab |

### How a money-out event is decided

1. **Frozen account** → DECLINE `ACCOUNT_FROZEN`.
2. **Funds** below the amount → DECLINE `INSUFFICIENT_FUNDS`.
3. **Rules:** facts are computed from the history *before* this event; enabled rules run by priority (ties by id), and a
   matching `stop` rule ends evaluation.
4. **Hold capacity** per Dhaka clock hour: a HOLD over capacity becomes APPROVE `HOLD_CAPACITY_EXCEEDED`.
5. **Freeze** when the final decision is DECLINE and a matched DECLINE rule says so.
6. **Apply** the money effect.

Money in is always credited, even into a frozen account. Analyst verdicts release (FRAUD) or capture (LEGIT) an open hold
exactly once; a FRAUD verdict on a transfer marks its payee as confirmed fraud.

### Rule compilation (the AI part)

Every rule text first goes to a **deterministic parser** for the desk's published conventions. Its result is used
directly only when it is structurally valid **and** every number, quoted value, enum word (RTGS, INTERNAL, ELDERLY, …)
and structural phrase ("either", "it is not the case that", "is one of", …) of the text is reflected in it. Only the
rules it cannot vouch for go to **one batched Groq LLM call per ruleset**. Each candidate must pass a strict
structural check (`compiler/check.js`: known keywords only, operator and value types, outcome vocabulary) and a literal
check (every number and quoted value in the text must appear in the compiled condition). Outcome words (decision, reason,
freeze, stop) are always re-checked deterministically. When both paths agree the result is accepted; when they disagree
the validated LLM condition is preferred. Model output is data only: nothing is executed.

Free-tier budget: Groq's free tier allows about 8,000 tokens per minute, so the compiler uses a compact prompt generated
from the engine's own keyword table, low reasoning effort, and a token-budget gate that reads Groq's rate-limit headers
and skips a call that cannot fit (the parser result is used instead) rather than spending a request on a 429.

Reliability: the compile starts the moment a ruleset arrives (even while it waits behind a gap) and has a hard 6.5 s
budget inside the 8 s request limit. At most 4 provider calls run at once, HTTP 429 opens a circuit breaker, and only
validated results are cached (capped at 2000 texts; failures are never cached). A rule that neither path can translate
becomes a never-match rule instead of failing the whole ruleset (decision D12 below).

### Correctness safeguards

- **Atomic commit:** the engine computes the decision and a list of ledger operations first, then applies all state
  changes in one synchronous block. A test throws mid-evaluation and checks that nothing changed.
- **Ledger invariant** after every event, per account: available = opening + credits − debits − open holds.
- **Exactly once:** each seq executes once; duplicates replay the stored response and never recompute it.
- **Process safety:** uncaught errors are logged instead of killing the process (which would lose every in-memory night),
  and sessions idle for 2 hours are swept so 48 hours of grading cannot exhaust memory.

### Specification gaps and our decisions

The organizers asked teams to resolve open points themselves. Every decision, with its evidence and confidence, is in
[`docs/ANALYSIS.md` §7](docs/ANALYSIS.md). The main ones:

- **Several rules match:** the most severe decision wins (DECLINE > HOLD > APPROVE); reason codes are the matched rules'
  reasons in evaluation order, each once, with `NONE` only when nothing else is reported. Isolated in `combine()` in
  `src/evaluator.js`.
- **Duplicates:** compared on the canonical payload without `received_at` (network-dependent and used by no rule).
- **Lost events:** one gap timeout per gap gives up all missing seqs at once, keeping every answer far under 8 s.
- **Untranslatable rule (D12):** it becomes never-match, so the rest of a new ruleset still goes live (a 422 would keep the
  old rules for the rest of the night).

## Deployment

Render web service on the **free** plan (see [`render.yaml`](render.yaml)), **exactly one instance** (state is in
memory), `npm ci`, health check `/health`, and `GROQ_API_KEY` / `GROQ_MODEL` as secret environment variables. Auto-deploy
is turned off after the final deploy, so the evaluated version never changes.

## Repository layout

```
src/                 service code (see Architecture)
test/                unit, integration and replay tests; test/nights/ has the hand-calculated nights
docs/spec/           the official problem pack (statement, rule language, Night 0, rulebook)
docs/ANALYSIS.md     problem analysis and decision log
docs/PLAN.md, docs/CONTRACTS.md, docs/members/   team plan, module contracts and per-member plans
.githooks/           commit-msg hook (enable with: git config core.hooksPath .githooks)
```

## Team

| Member | Role |
|---|---|
| Arif (`arifshekhk8`), team leader | engine, ledger, integration |
| Golam Moula (`golammoula287`) | HTTP, validation, ordering, deployment |
| Emon (`Emon404mon`) | facts, features, evaluator |
| Meherab (`meherabmehu`) | rule compiler |

## Credits

- [Node.js](https://nodejs.org/) and its built-in modules (`node:http`, `node:test`, `fetch`)
- [Groq API](https://console.groq.com/) for LLM inference (model `openai/gpt-oss-120b`), called with Node's built-in `fetch`;
  `groq-sdk` is declared in `package.json` but not used at runtime
- [dotenv](https://www.npmjs.com/package/dotenv) to load a local `.env` file during development
- [Render](https://render.com/) for hosting
- The problem pack in `docs/spec/` belongs to RUET CSE Fest 2K27 and is included for reference

## AI tools used

AI coding assistants were used, as the contest rules allow. Every member can explain the code.

| Member | Assistant | Used for |
|---|---|---|
| Arif | Claude (Claude Code, Claude Opus 5.5) | specification analysis, team plan and module contracts, review of every pull request, the engine/ledger module with its tests and hand-calculated test nights |
| Emon | Claude | facts, features and evaluator module with its tests |
| Golam | OpenAI GPT | HTTP, validation and sequencer module with its tests, deployment config |
| Meherab | OpenAI GPT | rule compiler module with its tests and benchmark |

At runtime the service itself calls a **Groq-hosted LLM (`openai/gpt-oss-120b`)** to translate the spoken rule texts (see Rule compilation).
