# M4: Rule Compiler (spoken English → exact rules)

**Assigned to: Meherab (`meherabmehu`)**

**Branch:** `meherab-compiler` · **Owns:** `src/compiler/*`, `test/compiler/*`, `test/compiler.test.js`
**Scoring dimensions you carry:** none are graded directly, but every mistranslated rule costs marks in Rule engine (14), Facts (18) and Consequences (12) on every event it touches. A 422 is never the right answer.

## Your plan

| Time | Task |
|---|---|
| 19:00 – 19:15 | `test/compiler/cases.json`: 30+ rule texts in the desk's style with the exact expected compiled JSON (do this first; it's your yardstick) |
| 19:15 – 19:55 | `llm.js` (Groq API, one call per enabled rule, in parallel), `check.js` (structural validation), `index.js` (memoize, sort, timeout, fallback) |
| 19:55 – 20:15 | `test/compiler/run.js`: compile all cases, diff against expected, print accuracy and latency. Iterate on the prompt. |
| 20:15 – 20:45 | Integration with the leader; `fallback.js` outcome extractor + the most common condition phrasings |
| 20:45 – 21:05 | **P1:** A1 ensemble (deterministic + LLM agreement, adjudication), A2 key rotation + stats |
| 21:05 – 21:30 | **P2:** A6 `compileDebug()`; more test cases; harden against timeouts |

## Done when
- [ ] 100 % of `cases.json` compile exactly via the LLM path, and every case's outcome (`then` + `stop`) also via the deterministic extractor
- [ ] Night 0 rulesets R-1 and R-2 compile exactly to Rule Language §1.7
- [ ] A ruleset with 5 rules compiles in under 6 s; on API failure, it falls back without crashing
- [ ] The API key is read from `process.env.GROQ_API_KEY` and never committed; the chosen model is set by `GROQ_MODEL`

---

## Master prompt (paste everything below into your AI coding tool, opened at the repo root)

```text
You are working in the repo "byte-city-mission-001", a Node.js (>=18, CommonJS, node:test) service for the RUET CSE Fest
"Night Watch" contest: a real-time bank fraud rule engine. Fraud rules arrive as spoken English inside JSON; my module turns
each rule text into an exact compiled rule that the evaluator runs. A mistranslated rule silently costs marks on every event
it touches, so exactness is everything. Code freeze 21:40 BST today.

FIRST read, in full: docs/PLAN.md, docs/ANALYSIS.md (its decision log section 7 is BINDING), docs/CONTRACTS.md, and ALL of docs/spec/rule_language.txt (the language, section 1.7
"How the desk speaks", section 1.8 on 422, and the keyword table in section 2), plus docs/spec/night0.json.
Those documents are the source of truth. If anything below conflicts with them, they win.

I am M4. I own ONLY: src/compiler/index.js, src/compiler/llm.js, src/compiler/fallback.js, src/compiler/check.js,
test/compiler/*, test/compiler.test.js. Do not edit other files. Implement exactly:
  async compileRuleset(raw) -> CompiledRuleset | null      (shape in docs/CONTRACTS.md §2)

GIT RULES (strict):
- Work ONLY on branch meherab-compiler: `git fetch origin && git switch -c meherab-compiler origin/main`. Push ONLY to meherab-compiler
  (`git push -u origin meherab-compiler`). NEVER push to main; code reaches main only through a Pull Request merged by the leader.
  To get teammates' merged work: `git fetch origin && git merge origin/main`.
- Run `git config core.hooksPath .githooks` once.
- NEVER add "Co-Authored-By", "Generated with ...", or any AI attribution to commits or PR text.
- Never commit .env or any API key. Small commits, imperative messages, push often. Open your PR to main early.

DESIGN
1. index.js compileRuleset(raw):
   - raw = { version, default:{decision,reason}, rules:[{id,priority,enabled,text}] }.
   - Memoize by JSON.stringify(raw) (store the PROMISE, so concurrent callers share one compile) and also cache per rule
     text (Map text -> {when, then, stop}). M1 calls this early, fire-and-forget; M2 awaits it later. Same promise.
   - Compile only enabled rules (disabled -> {id, priority, enabled:false, when:null, then:null, stop:false}).
   - Compile all enabled rules IN PARALLEL (one LLM call per rule). Overall deadline 6.5 s (the HTTP limit is 8 s and
     includes compiling). Per rule: LLM result -> check.js -> if invalid or timed out -> fallback.js -> if that fails too,
     the whole ruleset fails -> return null (engine answers 422).
   - Output rules sorted by priority asc, ties by id with plain code-point comparison (a < b), not localeCompare.
   - Outcome cross-check: extract then/stop deterministically from the text (see 4) and if the extractor is confident
     (exactly one decision verb, one reason phrase, one stop phrase) and the LLM disagrees, use the extractor's values.

2. llm.js: Groq API. Use the official npm package "groq-sdk" (CommonJS require), or plain fetch to Groq's
   OpenAI-compatible endpoint POST https://api.groq.com/openai/v1/chat/completions with header
   "Authorization: Bearer <GROQ_API_KEY>". Read the key from process.env.GROQ_API_KEY (never hard-code or commit it).
   - Timeout ~5500 ms per call (AbortController or the SDK's timeout option) and NO automatic retries (they would blow
     the 8 s budget). On timeout / HTTP error / 429 rate limit / bad JSON -> return null so index.js uses the fallback parser.
   - model: process.env.GROQ_MODEL. Pick the strongest instruction-following model available in the Groq console
     (a 70B+ class model). Test 2-3 models with test/compiler/run.js and keep the most accurate one that stays fast.
     Tell the leader which model you chose (it goes in the README).
   - temperature: 0 (same text -> same answer). response_format: { type: "json_object" } (JSON mode).
     max_tokens ~2000. Check finish_reason === "stop" (a "length" cut-off means failure -> fallback).
   - RATE LIMITS: Groq limits requests and tokens per minute per key, and during grading many nights run at once for 48 hours.
     So: (1) cache by rule text (most texts repeat), (2) keep the system prompt compact (only what is needed: the
     conventions + the keyword table in a short "keyword: meaning" form, not the whole PDF text), (3) treat 429 as a failure
     -> fallback. Check the key's limits in the Groq console and tell the leader if they look too low for the grading.
   - Measure latency. If one rule takes more than ~4 s at p95, tell the leader.
   - System prompt (stable text):
     the rule language (conditions, operators, missing semantics), ALL of section 1.7 conventions, the FULL keyword table
     of section 2 (you can read docs/spec/rule_language.txt at startup and embed the relevant part), the compiled-rule JSON
     shape, and the R-1/R-2 example with its exact answer. Instructions to the model:
       * Output ONLY one JSON object {"when":..., "then":{"decision","reason","freeze"}, "stop":bool}. No prose.
       * Use only keywords from the table. If the text mentions something the table does not define (a risk score, a window the
         table does not have, e.g. failed logins in the last 10 minutes), use the fact "undefined.<short_slug>". Never invent
         or approximate a keyword.
       * Numbers exactly as written; types exactly as named ("the number 1" -> 1, "the string \"7000\"" -> "7000", true/false,
         null). Quoted open-text values copied byte-for-byte (case, spaces, Bangla).
       * Boundary words: "X or more"/"at least X" -> gte; "X or less"/"no more than X" -> lte; "more than X" -> gt;
         "less than X" -> lt; "is not equal to"/"is something other than" -> neq; "it is not the case that ..." -> not over
         the whole group; "is missing or null" -> is_missing; "is one of" -> in; "is none of" -> not_in;
         "contains any of these, ignoring case" -> contains_any; lists keep every element in order;
         empty list/group said as "...which is never/always true" -> in [] / any [] / all [].
       * Grouping: "both A and B" -> all, "either A or B" -> any, "all of these"/"N things" -> all, "any one of these" -> any.
       * Published enum words: "sent by RTGS" -> event.rail eq "RTGS"; "elderly customers" -> event.customer.segment eq
         "ELDERLY"; "aged 60 or more" -> event.customer.age_band eq "60+"; "it's a transfer" -> event.type eq "TRANSFER" etc.
       * "a payee they have never paid before" -> counterparty.is_new eq true.
       * Outgoing payments are always said with their four kinds; pick the feature by measure (count/sum/max), key (same
         account / same customer / same card / same device / same payee) and window minutes, and whether "this one" counts.
       * Outcome words: approve/hold/decline; reasons "as an account takeover" ACCOUNT_TAKEOVER, "as mule activity"
         MULE_ACTIVITY, "as a social engineering scam" SOCIAL_ENGINEERING_SCAM, "as card testing" CARD_TESTING, "as a dormant
         reactivation" DORMANT_REACTIVATION, "with no fraud reason" NONE; "and freeze the account" -> freeze true (else false);
         "don't check any further rules" -> stop true, "keep checking the rest" -> stop false.
       * Memos and reason codes are context only: the text decides. Never add conditions that are not said.
   - Parse: JSON.parse the message content (take the first {...} block if there is extra text), then check.js.

3. check.js: validate a compiled rule strictly: when is a condition tree (leaf {fact:string, op, value} | {all:[...]} |
   {any:[...]} | {not:cond}), depth <= 6; op in eq neq gt gte lt lte in not_in contains_any is_missing; gt..lte value is an
   integer; in/not_in value is an array; contains_any value is an array of strings; eq/neq value is string|number|boolean|null;
   fact is a known keyword (from src/keywords.js once merged) OR starts with "undefined.", OR an event.* path; decision in
   APPROVE HOLD DECLINE; reason in the 5 families or NONE; freeze boolean (only true with DECLINE); stop boolean.

4. fallback.js: deterministic parser for the desk's conventions. Priority order:
   (a) outcome extractor (decision verb, reason phrase, freeze phrase, stop phrase): ALWAYS used for the cross-check;
   (b) condition parser for the common shapes: split on the published grouping words, map phrases to keywords with a phrase
       table built from the keyword table (window minutes, key, measure), numbers + boundary words, quoted strings, enum words.
   If (b) is not confident, return null rather than guess.

5. Tests:
   - test/compiler/cases.json: 25+ items {text, expected:{when,then,stop}} written by hand in the desk's style, covering every
     operator phrase, named types, lists incl. empty, not over a group, is_missing, nested both/either, outcome first vs last,
     one sentence vs two, freeze, stop vs continue, an undefined mention, built-ins (balance, hour, geo is home, pct of monthly
     average, first seen days, confirmed fraud, minutes since beneficiary add) and feature window variants. Include R-1 and R-2.
   - test/compiler/run.js: compiles every case through the real API (needs GROQ_API_KEY and GROQ_MODEL), prints mismatches as a JSON diff,
     accuracy %, p50/p95 latency. Also runs the outcome extractor on every case.
   - test/compiler.test.js (node:test, NO network): check.js, the outcome extractor, sorting, memoization, timeout -> fallback.

ADVANCED (only after the core passes). See docs/PLAN.md section 9 and CONTRACTS section 6:
A1 (P1) Ensemble: for each rule run the deterministic parser AND the LLM in parallel. Both valid and deep-equal -> accept
   ("agreed"). Only one valid -> use it, but for the LLM-only case still apply the outcome extractor. Both valid but different
   -> one adjudication call to the LLM with the rule text, the keyword table and both candidates, asking which is exactly right
   (or a corrected JSON); validate it with check.js ("adjudicated"). Stay inside the 6.5 s deadline; if time runs out prefer
   the LLM result that passes check.js.
A2 (P1) Keys: read GROQ_API_KEYS (comma-separated; fall back to GROQ_API_KEY). Round-robin; on 429 or 5xx switch to the next
   key for that call and mark the key cooling down for the retry-after period. getStats() -> {cacheHits, llm, fallback,
   agreed, adjudicated, failed, rateLimited, p95ms}.
A6 (P2) compileDebug(raw) -> {compiled, perRule:[{id, source, ms}]} for POST /debug/compile (used in the demo video).

When done with a task, run `npm test`, commit, push to meherab-compiler, and summarise what changed and what is left.
```
