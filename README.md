# Byte City · Night Watch (RUET CSE Fest 2K27 AI Hackathon, Mission 01)

A real-time bank fraud rule engine. It receives every event of a simulated banking night on `POST /decide`, keeps per-night
state (balances, holds, freezes, history), compiles the risk desk's spoken-English rules into exact rules, and returns one
correct decision per event, even when events arrive late, twice, out of order or not at all.

> **Team members: start here →** [`docs/PLAN.md`](docs/PLAN.md), then [`docs/ANALYSIS.md`](docs/ANALYSIS.md) (problem analysis + decision log), then [`docs/CONTRACTS.md`](docs/CONTRACTS.md),
> then your own file in [`docs/members/`](docs/members/). The problem pack is in [`docs/spec/`](docs/spec/).
> Before your first commit, run `git config core.hooksPath .githooks`. Push only to your own branch.

## Endpoints

- `GET /health` → `200 {"status":"ok"}`
- `POST /decide` → one event in, one decision out (see `docs/spec/problem_statement.txt` §5–§8)

## Tech stack

- Node.js ≥ 18 (CommonJS, built-in `node:http`, `node:test`)
- Rule compilation: Groq API (`groq-sdk`, model set by `GROQ_MODEL`) with a deterministic fallback parser
- State: in memory, one object per session; a single instance
- Hosting: Render

## Run locally

```bash
npm install
cp .env.example .env        # put GROQ_API_KEY and GROQ_MODEL in .env (never commit it)
npm start                   # http://localhost:3000, PORT to change
```

## Test

```bash
npm test                                                   # unit tests
node test/replay.js docs/spec/night0.json                  # replay the practice night against localhost
node test/replay.js docs/spec/night0.json --base https://<our-render-url>
```

## Architecture

See [`docs/PLAN.md` §3](docs/PLAN.md#3-architecture-one-nodejs-process-in-memory-state).

## Team

| Role | Member |
|---|---|
| M1: HTTP, validation, ordering, deploy | Golam Moula (`golammoula287`) |
| M2: Engine, ledger, pipeline · **Team leader** | Arif (`arifshekhk8`) |
| M3: Facts, features, evaluator | Emon (`Emon404mon`) |
| M4: Rule compiler | Meherab (`meherabmehu`) |

## Credits

- [Node.js](https://nodejs.org/) runtime and built-in modules (`node:http`, `node:test`)
- [Groq API](https://console.groq.com/) and [`groq-sdk`](https://www.npmjs.com/package/groq-sdk): LLM inference for rule compilation
- [Render](https://render.com/) for hosting
- _add every other library, API or dataset you use here_

## AI tools used

Required by the contest rules. Every member lists the assistants they used:

- Claude Code (Claude Opus 5.5) was used for planning and the task breakdown (`docs/`)
- Groq API (model: _fill in the chosen GROQ_MODEL_) is used at runtime to compile the English rule texts
- _members: add your tools here (e.g. Cursor, GitHub Copilot, ChatGPT)_
