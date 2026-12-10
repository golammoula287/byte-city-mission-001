"use strict";

require("dotenv").config({ quiet: true });

const assert = require("node:assert/strict");
const cases = require("./cases.json");
const benchmarks = require("./benchmarks.json");
const fallback = require("../../src/compiler/fallback");
const compiler = require("../../src/compiler");

function diff(expected, actual, path = "$") {
  try { assert.deepEqual(actual, expected); return []; } catch { /* describe mismatched leaves */ }
  if (Object.is(expected, actual)) return [];
  if (!expected || !actual || typeof expected !== "object" || typeof actual !== "object") {
    return [{ path, expected, actual }];
  }
  const keys = new Set([...Object.keys(expected), ...Object.keys(actual)]);
  return [...keys].flatMap((key) => diff(expected[key], actual[key], `${path}.${key}`));
}

function buildSamples() {
  const byText = new Map();
  const add = (sample, source, id) => {
    if (!sample || typeof sample.text !== "string" || !sample.expected) throw new Error(`Invalid benchmark case: ${id}`);
    const previous = byText.get(sample.text);
    if (previous) {
      if (diff(previous.expected, sample.expected).length) throw new Error(`Conflicting expected translations for ${id}`);
      previous.sources.add(source);
      previous.ids.push(id);
      return;
    }
    byText.set(sample.text, { text: sample.text, expected: sample.expected, sources: new Set([source]), ids: [id] });
  };
  cases.forEach((sample, index) => add(sample, "fixture", `fixture-${index + 1}`));
  benchmarks.forEach((sample) => add(sample, sample.source, sample.id));
  return [...byText.values()];
}

function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return Number(sorted[Math.max(0, Math.ceil(sorted.length * p) - 1)].toFixed(1));
}

async function main() {
  if (!process.env.GROQ_API_KEY || !process.env.GROQ_MODEL) {
    process.stderr.write("Set GROQ_API_KEY and GROQ_MODEL in the local .env file before running the live benchmark.\n");
    process.exitCode = 2;
    return;
  }

  const samples = buildSamples();
  const batchSize = Math.min(5, Math.max(1, Number(process.env.COMPILER_BENCH_BATCH_SIZE) || 5));
  const batches = [];
  for (let index = 0; index < samples.length; index += batchSize) batches.push(samples.slice(index, index + batchSize));
  const batchLatencies = [];
  const resultsByIndex = new Map();
  let compiledBatches = 0;
  const started = performance.now();
  const pauseMs = Math.max(60000, Number(process.env.COMPILER_BENCH_PAUSE_MS) || 60000);
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  for (const [batchNumber, items] of batches.entries()) {
    if (batchNumber > 0) {
      process.stderr.write(`Waiting ${Math.ceil(pauseMs / 1000)}s before benchmark batch ${batchNumber + 1}/${batches.length}.\n`);
      await pause(pauseMs);
      while (compiler.getStats().circuitOpen) {
        process.stderr.write("Groq circuit is still open; waiting for its cooldown before the next batch.\n");
        await pause(5000);
      }
    }
    const raw = {
      version: `live-compiler-benchmark-${batchNumber + 1}`,
      default: { decision: "APPROVE", reason: "NONE" },
      rules: items.map((item, index) => ({
        id: `bench-${String(batchNumber * batchSize + index + 1).padStart(3, "0")}`,
        priority: index + 1,
        enabled: true,
        text: item.text
      }))
    };
    const batchStarted = performance.now();
    const result = await compiler.compileDebug(raw);
    batchLatencies[batchNumber] = performance.now() - batchStarted;
    if (result.compiled) compiledBatches += 1;
    const actualById = new Map((result.compiled && result.compiled.rules || []).map((rule) => [rule.id, rule]));
    for (const [index, item] of items.entries()) {
      const id = `bench-${String(batchNumber * batchSize + index + 1).padStart(3, "0")}`;
      resultsByIndex.set(batchNumber * batchSize + index, {
        actual: actualById.get(id),
        provider: result.perRule.find((entry) => entry.id === id)?.source || "missing"
      });
    }
    process.stderr.write(`Finished benchmark batch ${batchNumber + 1}/${batches.length} in ${batchLatencies[batchNumber].toFixed(0)} ms; provider calls so far: ${compiler.getStats().llm}.\n`);
  }
  const elapsed = performance.now() - started;
  const groups = new Map();
  let exact = 0;
  let outcomeExact = 0;
  let fallbackExact = 0;
  const mismatches = [];

  for (const [index, item] of samples.entries()) {
    const { actual, provider } = resultsByIndex.get(index) || {};
    const translated = actual && { when: actual.when, then: actual.then, stop: actual.stop };
    const differences = diff(item.expected, translated);
    const isExact = differences.length === 0;
    if (isExact) exact += 1;
    else mismatches.push({ id: item.ids, sources: [...item.sources], provider: provider || "missing", differences });
    const expectedOutcome = {
      decision: item.expected.then.decision,
      reason: item.expected.then.reason,
      freeze: item.expected.then.freeze,
      stop: item.expected.stop
    };
    const outcomeIsExact = diff(expectedOutcome, fallback.extractOutcome(item.text)).length === 0;
    if (outcomeIsExact) outcomeExact += 1;
    if (!diff(item.expected, fallback.compileRule(item.text)).length) fallbackExact += 1;
    for (const groupName of item.sources) {
      const group = groups.get(groupName) || { exact: 0, outcomeExact: 0, total: 0 };
      group.total += 1;
      if (isExact) group.exact += 1;
      if (outcomeIsExact) group.outcomeExact += 1;
      groups.set(groupName, group);
    }
  }

  const accuracy = (entry) => ({
    ...entry,
    accuracy: entry.total ? Number((100 * entry.exact / entry.total).toFixed(2)) : 0
  });
  const report = {
    model: process.env.GROQ_MODEL,
    providerCalls: compiler.getStats().llm,
    uniqueRules: samples.length,
    rulesPerBatch: batchSize,
    batchCount: batches.length,
    compiler: accuracy({ exact, total: samples.length }),
    deterministicOutcome: accuracy({ exact: outcomeExact, total: samples.length }),
    accuracyBySource: Object.fromEntries([...groups].map(([name, entry]) => [name, {
      compiler: accuracy({ exact: entry.exact, total: entry.total }),
      outcome: accuracy({ exact: entry.outcomeExact, total: entry.total })
    }])),
    deterministicFallback: accuracy({ exact: fallbackExact, total: samples.length }),
    latency: {
      totalMs: Number(elapsed.toFixed(1)),
      p50Ms: percentile(batchLatencies, 0.5),
      p95Ms: percentile(batchLatencies, 0.95)
    },
    compilerStats: compiler.getStats(),
    mismatches
  };
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (compiledBatches !== batches.length || exact !== samples.length) process.exitCode = 1;
}

if (require.main === module && process.env.COMPILER_BENCHMARK === "1") {
  main().catch((error) => {
    process.stderr.write(`Benchmark failed: ${error && error.message || "unknown error"}\n`);
    process.exitCode = 1;
  });
}
