"use strict";

const assert = require("node:assert/strict");
const cases = require("./cases.json");
const fallback = require("../../src/compiler/fallback");
const compiler = require("../../src/compiler");

function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return Number(sorted[Math.max(0, Math.ceil(sorted.length * p) - 1)].toFixed(1));
}

function diff(expected, actual, path = "$") {
  try { assert.deepEqual(actual, expected); return []; } catch { /* describe the mismatched leaves */ }
  if (Object.is(expected, actual)) return [];
  if (!expected || !actual || typeof expected !== "object" || typeof actual !== "object") {
    return [{ path, expected, actual }];
  }
  const keys = new Set([...Object.keys(expected), ...Object.keys(actual)]);
  return [...keys].flatMap((key) => diff(expected[key], actual[key], `${path}.${key}`));
}

async function main() {
  if (!process.env.GROQ_API_KEY || !process.env.GROQ_MODEL) {
    process.stderr.write("Set GROQ_API_KEY and GROQ_MODEL in the environment before running the live benchmark.\n");
    process.exitCode = 2;
    return;
  }

  const limit = Math.min(cases.length, Math.max(1, Number(process.env.COMPILER_BENCH_LIMIT) || cases.length));
  const selected = cases.slice(0, limit);
  const raw = {
    version: "live-compiler-benchmark",
    default: { decision: "APPROVE", reason: "NONE" },
    rules: selected.map((item, index) => ({ id: `case-${String(index + 1).padStart(3, "0")}`, priority: index + 1, enabled: true, text: item.text }))
  };
  const started = performance.now();
  const result = await compiler.compileDebug(raw);
  const elapsed = performance.now() - started;
  const actualById = new Map((result.compiled && result.compiled.rules || []).map((rule) => [rule.id, rule]));
  const sourceById = new Map(result.perRule.map((rule) => [rule.id, rule.source]));
  const mismatches = [];
  let exact = 0;
  let outcomeCorrect = 0;
  let fallbackCorrect = 0;
  for (const [index, item] of selected.entries()) {
    const id = `case-${String(index + 1).padStart(3, "0")}`;
    const actual = actualById.get(id);
    const translated = actual && { when: actual.when, then: actual.then, stop: actual.stop };
    const differences = diff(item.expected, translated);
    if (!differences.length) exact += 1;
    else mismatches.push({ case: index + 1, source: sourceById.get(id) || "missing", differences });
    const expectedOutcome = {
      decision: item.expected.then.decision,
      reason: item.expected.then.reason,
      freeze: item.expected.then.freeze,
      stop: item.expected.stop
    };
    if (diff(expectedOutcome, fallback.extractOutcome(item.text)).length === 0) outcomeCorrect += 1;
    if (diff(item.expected, fallback.compileRule(item.text)).length === 0) fallbackCorrect += 1;
  }
  const report = {
    model: process.env.GROQ_MODEL,
    batchSize: selected.length,
    compiler: {
      exact,
      total: selected.length,
      accuracy: selected.length ? Number((100 * exact / selected.length).toFixed(2)) : 0,
      latencyMs: Number(elapsed.toFixed(1)),
      mismatches
    },
    deterministicOutcome: { exact: outcomeCorrect, total: selected.length },
    deterministicFallback: { exact: fallbackCorrect, total: selected.length },
    latency: { p50Ms: percentile([elapsed], 0.5), p95Ms: percentile([elapsed], 0.95) },
    compilerStats: compiler.getStats()
  };
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (!result.compiled || exact !== selected.length || outcomeCorrect !== selected.length) process.exitCode = 1;
}

if (require.main === module && process.env.COMPILER_BENCHMARK === "1") {
  main().catch((error) => {
    process.stderr.write(`Benchmark failed: ${error && error.message || "unknown error"}\n`);
    process.exitCode = 1;
  });
}
