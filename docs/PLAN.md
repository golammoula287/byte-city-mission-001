# Night Watch — Master Plan (Team plan for Mission 01)

Read this file first, then `docs/CONTRACTS.md`, then your own file in `docs/members/`.
The full problem is in `docs/spec/` (`problem_statement.txt`, `rule_language.txt`, `night0.json`, the contest `rulebook.txt`, plus the original PDFs).
**The spec is the boss.** If this plan disagrees with the spec, the spec wins. Tell the team in the group chat.

---

## 0. Rule #1: commits and pushes (read before your first commit)

- **No AI attribution in git, ever.** That means no `Co-Authored-By:` trailer for any AI, no "Generated with Claude Code" line, and no 🤖 line in any commit message, PR title, PR description, tag or release.
- Before your first commit, install the repo hook, which strips those lines automatically:
  ```bash
  git config core.hooksPath .githooks
  ```
- If you use Claude Code, Cursor, Copilot or another AI tool, tell it this rule. Every member prompt already includes it.
- Merge PRs with **"Create a merge commit"** or **"Rebase and merge"**. Do not use "Squash and merge", because GitHub adds `Co-authored-by:` trailers when it squashes.
- If a trailer still gets in, amend it out and run `git push --force-with-lease` on your own branch.
- Commit small and often, with clear imperative messages such as "Add gap timeout to sequencer". The contest wants regular commits.

### Branch rule
- **Every member pushes only to their own branch:** M1 → `m1-http`, M2 → `m2-engine`, M3 → `m3-facts`, M4 → `m4-compiler`.
- **Nobody pushes to `main` directly.** Code reaches `main` only through a Pull Request from your branch, and only the leader merges.
- Start your branch from the latest `main`: `git fetch origin && git switch -c <your-branch> origin/main`.
- To get teammates' merged work, run `git fetch origin && git merge origin/main` on your branch. Never force-push someone else's branch.

## 1. Timeline (all BST, 10 Dec 2026)

| Time | What | Who |
|---|---|---|
| 18:30 – 18:45 | Everyone reads `docs/spec/*` (at least Statement §5–§10 and Rule Language §1.4–§1.7) + this plan | all |
| 18:45 – 18:55 | **Phase 0**: M1 pushes the skeleton (all files from CONTRACTS §1 as stubs that export the agreed functions) to `m1-http` and opens a PR. The leader merges it into `main` at once. Everyone then merges `origin/main` into their own branch. | M1 + Leader |
| 18:55 – 20:15 | **Phase 1**: build your own module on your own branch, with unit tests. Push only to your branch, often. Open your PR to `main` early. | all |
| 20:15 – 20:45 | **Phase 2**: merge all PRs into `main`, run `node test/replay.js docs/spec/night0.json` locally until it is 100 % | Leader + all |
| 20:45 – 21:10 | **Phase 3**: deploy to Render, replay Night 0 against the live URL, run every member's extra test nights | M1 + M4 |
| 21:10 – 21:40 | **Phase 4**: bug fixing from test results. README. Record the explanation video. | all |
| **21:40** | **Code freeze.** Last merge, last deploy. Verify `/health` and the Night 0 replay on the live URL. | Leader |
| 21:45 – 21:55 | Leader submits the Google Form: base URL, repo link, commit hash, video link | Leader |
| 22:00 | Submissions lock. **No commits and no redeploys after this, or the score becomes zero.** | all |
| 22:00 – 22:05 | Repo owner (Golam) makes the repo **public** | Golam |
| until 14 Dec 22:00 | Keep the service up and unchanged. Watch the Render dashboard. | Leader |

Form: https://docs.google.com/forms/d/e/1FAIpQLSedM6xNr6XkC3lNcCoXlHx9XqOdeyBBOaUbdXGGo4gqprLf5g/viewform

## 2. Team and roles

| Role | Owns | Branch | Member |
|---|---|---|---|
| **M1: HTTP, validation, ordering, deploy** | `src/server.js`, `src/validate.js`, `src/sessions.js`, `src/canonical.js`, `test/replay.js`, Render | `m1-http` | **Golam Moula (`golammoula287`)**, also owns the Render account |
| **M2: Engine, ledger, pipeline (integration owner)** | `src/engine.js`, `src/ledger.js`, `test/nights/*` | `m2-engine` | **Arif (`arifshekhk8`), team leader** |
| **M3: Facts, features, evaluator** | `src/keywords.js`, `src/facts.js`, `src/evaluator.js` | `m3-facts` | **Emon (`Emon404mon`)** |
| **M4: Rule compiler (English → rules)** | `src/compiler/*`, `test/compiler/*` | `m4-compiler` | **Meherab (`meherabmehu`)** |

Members: **Arif (`arifshekhk8`), team leader, M2** · Golam Moula (`golammoula287`, repo owner, M1, Render) · Emon (`Emon404mon`, M3) · Meherab (`meherabmehu`, M4).

**Leader (Arif):** the only person who merges into `main`. Reviews **every** PR line by line before merging (checklist in §7), submits the form, and owns the final deploy. Golam owns the repo settings (private now, public 22:00–22:05) and the Render account (deploys, env vars, auto-deploy off at 21:40).

Each member has a plan plus a **master prompt** to paste into their AI tool: `docs/members/M1-http-ordering.md`, `M2-engine-ledger.md`, `M3-facts-evaluator.md`, `M4-rule-compiler.md`.

**Only edit the files you own.** If you need a change in someone else's file, ask them. If it's tiny and urgent, make it and tell them. Interfaces are frozen in `docs/CONTRACTS.md`; changing one needs a message to the whole team.

## 3. Architecture (one Node.js process, in-memory state)

```
HTTP POST /decide
   │
   ▼
server.js ── parse JSON ── validate.js (400 errors) ──► sessions.js (per session_id)
                                                          │  • duplicate → replay stored response
                                                          │  • different payload → 409 PAYLOAD_MISMATCH
                                                          │  • seq already given up → 409 STALE_SEQ
                                                          │  • buffer out-of-order events, release in seq order
                                                          │  • gap timer (config.gap_timeout_ms) gives up a missing seq
                                                          ▼ (strictly one event at a time, in seq order)
                                                       engine.js  (M2)
                                                          │  SESSION_START / RULES_UPDATE ──► compiler (M4) → compiled ruleset
                                                          │  money events ──► the 7-step pipeline (Statement §10.2)
                                                          │        step 4 ──► facts.js + evaluator.js (M3)
                                                          │  ANALYST_VERDICT ──► ledger (release / capture, confirmed fraud)
                                                          ▼
                                                       { status, body } stored under seq, sent back
```

- **Language:** Node.js ≥ 18, CommonJS (`require`), like the existing boilerplate. Keep using plain `node:http`. The only runtime dependency is `groq-sdk` (M4), for the Groq API.
- **State:** in memory, one object per session. **A single Render instance only.** Never scale above 1, or sessions would split across instances.
- **Concurrency:** Node runs on one thread. `sessions.js` handles a session's events one at a time, in seq order, through a promise chain. That makes rush-hour races impossible: 30 parallel requests on one account are handled one by one in seq order.
- **Tests:** `node --test` (built-in). Each member writes `test/<module>.test.js`. `test/replay.js` replays whole night files.

## 4. Open questions for the organizers (leader: ask on Discord or email csefest@cse.ruet.ac.bd now)

1. **Several matching rules.** The spec never says how several matched rules with different decisions combine into one decision and one `reason_codes` list. Our default, kept in one function, `combine()` in `src/evaluator.js`, so it's easy to change:
   - decision = the most severe matched decision, DECLINE > HOLD > APPROVE; the default if nothing matched;
   - reason_codes = the reasons of the matched rules in evaluation order, de-duplicated, with `NONE` dropped unless it's the only one; `[default.reason]` if nothing matched.
2. The statement mentions a **"Night Watch Participant Guidelines"** document that isn't in the zip. Ask for it.
3. Does a duplicate delivery always have a byte-identical `received_at`? We ignore `received_at` when comparing payloads.

## 5. Definition of done (before 21:40)

- [ ] `GET /health` → 200 `{"status":"ok"}` on the Render URL
- [ ] `node test/replay.js docs/spec/night0.json --base <URL>` → every check passes
- [ ] All extra nights in `test/nights/` pass locally and live
- [ ] No request takes more than 8 s, including rule compilation (target: < 5 s)
- [ ] The process never crashes on bad input (fuzz it with garbage bodies)
- [ ] README: setup, stack, architecture, **AI tools used** (a contest rule), team
- [ ] Render auto-deploy **turned OFF** after the final deploy, so a stray push can't redeploy after 22:00
- [ ] Render: a paid "Starter" always-on instance, or a free one kept awake by UptimeRobot pinging `/health` every 5 min. A free instance that has fallen asleep takes ~30–60 s to wake, which is longer than the 8 s request limit.
- [ ] `GROQ_API_KEY` and `GROQ_MODEL` are set in Render environment variables, **never committed**

## 6. Contest rules that affect our code (from `docs/spec/rulebook.txt` and the Discord announcement)

- The repo was created after the problem was revealed (18:08). Commit regularly. **Keep it private until 22:00, public by 22:05.**
- **No hard-coded or faked outputs.** Never special-case Night 0 data; hidden nights use other accounts, rules and thresholds.
- Credit every library, API and SDK, plus every AI assistant, in the README.
- Every member must be able to explain the whole codebase, because organisers may call us for a walkthrough. Read each other's modules during Phase 4.
- No help from anyone outside the team, and don't share the problem or code with other teams.
- Tie-break includes the **earlier submission**: submit as soon as the final deploy is verified.
- After 22:00: no commits, no redeploys, the service stays up and unchanged until **14 Dec 22:00**.

## 7. Leader review checklist (every PR, before merge)

- [ ] Only touches the files that member owns (CONTRACTS §1); exported names and shapes match CONTRACTS §3 exactly
- [ ] Commit messages: no `Co-Authored-By`, no "Generated with", no 🤖; the PR description is clean too
- [ ] `npm test` passes on the branch merged with the latest `main`
- [ ] No secrets (`.env`, API keys) and no `node_modules` committed
- [ ] No hard-coded Night 0 values (account ids, amounts, rule ids, session ids)
- [ ] No extra fraud logic beyond the spec, and no `console.log` spam in hot paths
- [ ] Spot-check 3 spec rules relevant to that module against the code (use §8 as the list)
- [ ] Merge with "Create a merge commit" or "Rebase and merge", never "Squash and merge"

## 8. Traps that cost marks (everyone should know these)

- Duplicate delivery: answer with **exactly** the first response for that seq, even if the rules changed since. That includes a stored 422.
- An invalid event (400) changes no state, isn't stored and doesn't take its seq's turn. A 422 **does** take its seq's turn.
- `facts` = every built-in fact and feature read by any **enabled** rule of the live ruleset, whether or not that rule matched or was reached. Never `event.*`. Missing → `null`.
- Missing fact or type mismatch → the leaf is **false** for every operator except `is_missing`, and that includes `neq` and `not_in`. A `not` around it flips it to true.
- Booleans are not numbers. `"7000"` is not `7000`.
- Features count **history**: every valid, non-duplicate event processed earlier in this night, in seq order, whatever its decision. That includes events from before the RULES_UPDATE that introduced the rule.
- Windows include both ends: `[t − W, t]` on `ts`. "Minutes since" = floor.
- Money in is always credited, even into a frozen account. HOLD reserves money. FRAUD on a held event releases it; LEGIT captures it, and on an INTERNAL transfer also credits the receiver.
- Hold capacity counts final HOLDs per Dhaka clock hour of the event `ts`. It never comes back within that hour.
- Never add fraud checks of our own. Apply the text exactly, even if it looks wrong.
