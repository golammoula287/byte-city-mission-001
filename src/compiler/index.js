"use strict";

const { isDeepStrictEqual } = require("node:util");
const llm = require("./llm");
const fallback = require("./fallback");
const { validateCompiledRule } = require("./check");

const TOTAL_BUDGET_MS = 6500;
const RULE_TIMEOUT_MS = 5500;
const ADJUDICATION_RESERVE_MS = 2500;
const MAX_PROVIDER_CONCURRENCY = 4;
const MAX_CACHE_ENTRIES = 2000;
const inflight = new Map();
const ruleTextCache = new Map();
const diagnostics = new Map();
let stats = { cacheHits: 0, llm: 0, fallback: 0, agreed: 0, adjudicated: 0, failed: 0, rateLimited: 0 };
const latencies = [];
const MAX_LATENCIES = 2048;
let circuitUntil = 0;
let activeProviderCalls = 0;
const providerQueue = [];

function now() { return Number(process.hrtime.bigint()) / 1e6; }
function clone(value) { return value === undefined ? undefined : JSON.parse(JSON.stringify(value)); }
function ruleOrder(a, b) { return a.priority - b.priority || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0); }

function recordLatency(ms) {
  latencies.push(ms);
  if (latencies.length > MAX_LATENCIES) latencies.splice(0, latencies.length - MAX_LATENCIES);
}

function percentile95() {
  if (!latencies.length) return 0;
  const sorted = [...latencies].sort((a, b) => a - b);
  return Number(sorted[Math.ceil(sorted.length * 0.95) - 1].toFixed(1));
}

function getStats() {
  return { ...stats, circuitOpen: Date.now() < circuitUntil, p95ms: percentile95() };
}

function acquireProviderSlot(deadline) {
  if (activeProviderCalls < MAX_PROVIDER_CONCURRENCY) {
    activeProviderCalls += 1;
    return Promise.resolve(true);
  }
  const waitMs = Math.max(0, Math.min(6500, deadline - now()));
  if (!waitMs) return Promise.resolve(false);
  return new Promise((resolve) => {
    const entry = { resolve, settled: false, timer: null };
    entry.timer = setTimeout(() => {
      if (entry.settled) return;
      entry.settled = true;
      resolve(false);
    }, waitMs);
    providerQueue.push(entry);
  });
}

function releaseProviderSlot() {
  activeProviderCalls = Math.max(0, activeProviderCalls - 1);
  while (providerQueue.length && activeProviderCalls < MAX_PROVIDER_CONCURRENCY) {
    const next = providerQueue.shift();
    if (next.settled) continue;
    next.settled = true;
    clearTimeout(next.timer);
    activeProviderCalls += 1;
    next.resolve(true);
  }
}

function cacheSet(key, value) {
  if (ruleTextCache.has(key)) ruleTextCache.delete(key);
  ruleTextCache.set(key, clone(value));
  if (ruleTextCache.size > MAX_CACHE_ENTRIES) ruleTextCache.delete(ruleTextCache.keys().next().value);
}

function diagnosticSet(key, value) {
  if (diagnostics.has(key)) diagnostics.delete(key);
  diagnostics.set(key, value);
  if (diagnostics.size > MAX_CACHE_ENTRIES) diagnostics.delete(diagnostics.keys().next().value);
}

async function providerCall(fn, args, deadline, callOptions = {}) {
  if (!process.env.GROQ_API_KEY || !process.env.GROQ_MODEL || Date.now() < circuitUntil) return null;
  if (!await acquireProviderSlot(deadline)) return null;
  try {
    if (Date.now() < circuitUntil) return null;
    const remaining = deadline - now();
    if (remaining <= 40) return null;
    const started = now();
    stats.llm += 1;
    const controller = new AbortController();
    const timeoutMs = Math.max(1, Math.min(RULE_TIMEOUT_MS, remaining - 100));
    let timer;
    const call = Promise.resolve().then(() => fn(...args, {
      ...callOptions,
      key: process.env.GROQ_API_KEY,
      model: process.env.GROQ_MODEL,
      timeoutMs,
      signal: controller.signal
    })).catch(() => null);
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve(null);
      }, timeoutMs);
    });
    const result = await Promise.race([call, timeout]);
    clearTimeout(timer);
    recordLatency(now() - started);
    if (result && result.status === 429) {
      stats.rateLimited += 1;
      circuitUntil = Date.now() + Math.max(1000, result.retryAfterMs || 1000);
    }
    return result && result.ok ? result : null;
  } catch {
    return null;
  } finally {
    releaseProviderSlot();
  }
}

function crossCheckOutcome(candidate, text) {
  const outcome = fallback.extractOutcome(text);
  if (!outcome) return candidate;
  const adjusted = {
    when: candidate.when,
    then: { decision: outcome.decision, reason: outcome.reason, freeze: outcome.freeze },
    stop: outcome.stop
  };
  return validateCompiledRule(adjusted) ? adjusted : candidate;
}

function quotedValues(text) {
  return [...String(text).matchAll(/"((?:\\.|[^"\\])*)"/gs)]
    .map((match) => match[1].replace(/\\(["\\])/g, "$1"));
}

function literalProblems(text, candidate) {
  const outside = String(text).replace(/"(?:\\.|[^"\\])*"/gs, " ");
  // A hyphen between digits is a range separator (e.g. age 18-25), not a minus sign.
  const numbers = [...outside.matchAll(/(?<![\d])-?\d+/g)].map((match) => match[0]);
  const serialized = JSON.stringify(candidate.when);
  const problems = [];
  for (const token of numbers) {
    const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const windowMarker = new RegExp(`_${escaped}m(?![\\d])`);
    if (!new RegExp(`(?<![\\d])${escaped}(?![\\d])`).test(serialized)
      && !windowMarker.test(serialized)) problems.push(`number ${token} is missing from the compiled conditions`);
  }
  const strings = new Set();
  const visit = (value) => {
    if (typeof value === "string") strings.add(value);
    else if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === "object") Object.values(value).forEach(visit);
  };
  visit(candidate.when);
  for (const value of quotedValues(text)) {
    if (!strings.has(value)) problems.push(`quoted value ${JSON.stringify(value)} was not preserved exactly`);
  }
  return problems;
}

function neverMatchPlaceholder(text) {
  const outcome = fallback.extractOutcome(text);
  return {
    when: { any: [] },
    then: outcome
      ? { decision: outcome.decision, reason: outcome.reason, freeze: outcome.freeze }
      : { decision: "APPROVE", reason: "NONE", freeze: false },
    stop: outcome ? outcome.stop : false
  };
}

async function compileInternal(raw, deadline) {
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.rules) || !raw.default) return { compiled: null, perRule: [] };
  const started = now();
  const perRule = [];
  const compiledById = new Map();
  const pendingRules = [];
  for (const rule of raw.rules) {
    if (!rule.enabled) {
      compiledById.set(rule.id, { id: rule.id, priority: rule.priority, enabled: false, when: null, then: null, stop: false });
      perRule.push({ id: rule.id, source: "cache", ms: 0 });
    } else if (typeof rule.text !== "string") {
      stats.failed += 1;
      stats.fallback += 1;
      compiledById.set(rule.id, { id: rule.id, priority: rule.priority, enabled: true, ...neverMatchPlaceholder("") });
      perRule.push({ id: rule.id, source: "fallback", ms: 0 });
    } else if (ruleTextCache.has(rule.text)) {
      stats.cacheHits += 1;
      const cached = ruleTextCache.get(rule.text);
      compiledById.set(rule.id, { id: rule.id, priority: rule.priority, enabled: true, ...clone(cached.candidate) });
      perRule.push({ id: rule.id, source: "cache", ms: 0 });
    } else {
      pendingRules.push(rule);
    }
  }

  const [locals, batch] = await Promise.all([
    Promise.all(pendingRules.map((rule) => Promise.resolve().then(() => fallback.compileRule(rule.text)))),
    pendingRules.length ? providerCall(llm.compileBatch, [pendingRules.map((rule, index) => ({ id: String(index), text: rule.text }))], deadline) : null
  ]);
  const remoteByIndex = new Map();
  if (batch && batch.ok && batch.candidate && Array.isArray(batch.candidate.rules)) {
    for (const item of batch.candidate.rules) {
      if (item && typeof item.id === "string" && /^(0|[1-9]\d*)$/.test(item.id)
        && Number(item.id) < pendingRules.length && !remoteByIndex.has(item.id)) {
        const { id, ...candidate } = item;
        remoteByIndex.set(Number(id), candidate);
      }
    }
  }

  const retryIssues = {};
  const literalRejected = new Set();
  pendingRules.forEach((rule, index) => {
    const candidate = remoteByIndex.get(index);
    if (candidate && validateCompiledRule(candidate)) {
      const issues = literalProblems(rule.text, candidate);
      if (issues.length) {
        retryIssues[String(index)] = issues;
        literalRejected.add(index);
      }
    }
  });
  if (Object.keys(retryIssues).length && deadline - now() > 250) {
    const retry = await providerCall(llm.compileBatch, [pendingRules.map((rule, index) => ({ id: String(index), text: rule.text }))], deadline, { retryIssues });
    if (retry && retry.ok && retry.candidate && Array.isArray(retry.candidate.rules)) {
      for (const item of retry.candidate.rules) {
        if (!item || typeof item.id !== "string" || !(item.id in retryIssues)) continue;
        const candidate = { when: item.when, then: item.then, stop: item.stop };
        if (validateCompiledRule(candidate)) {
          const index = Number(item.id);
          const rule = pendingRules[index];
          if (rule && literalProblems(rule.text, candidate).length === 0) {
            remoteByIndex.set(index, candidate);
            literalRejected.delete(index);
          }
        }
      }
    }
  }
  for (const index of literalRejected) {
    // Keep the valid LLM candidate if deterministic parsing cannot translate this rule.
    // Otherwise prefer the local parse over an LLM answer that dropped a required literal.
    if (locals[index] && validateCompiledRule(locals[index])) remoteByIndex.delete(index);
  }

  const conflicts = [];
  if (process.env.COMPILER_ADJUDICATE === "1" && deadline - now() > ADJUDICATION_RESERVE_MS && Date.now() >= circuitUntil) {
    pendingRules.forEach((rule, index) => {
      const local = locals[index];
      const remote = remoteByIndex.get(index);
      const checkedRemote = remote && crossCheckOutcome(remote, rule.text);
      if (local && checkedRemote && validateCompiledRule(local) && validateCompiledRule(checkedRemote)
        && !isDeepStrictEqual(local, checkedRemote)) {
        conflicts.push({ id: String(index), text: rule.text, local, llm: checkedRemote });
      }
    });
  }
  const adjudicatedByIndex = new Map();
  if (conflicts.length && deadline - now() > ADJUDICATION_RESERVE_MS) {
    const adjudicated = await providerCall(llm.adjudicateBatch, [conflicts], deadline);
    if (adjudicated && adjudicated.ok && adjudicated.candidate && Array.isArray(adjudicated.candidate.rules)) {
      for (const item of adjudicated.candidate.rules) {
        if (!item || typeof item.id !== "string") continue;
        const candidate = { when: item.when, then: item.then, stop: item.stop };
        if (validateCompiledRule(candidate)) adjudicatedByIndex.set(Number(item.id), candidate);
      }
    }
  }

  for (const [index, rule] of pendingRules.entries()) {
    const localCandidate = locals[index];
    const localValid = localCandidate && validateCompiledRule(localCandidate);
    let remoteCandidate = remoteByIndex.get(index);
    if (remoteCandidate) remoteCandidate = crossCheckOutcome(remoteCandidate, rule.text);
    const remoteValid = remoteCandidate && validateCompiledRule(remoteCandidate);
    let result;
    const adjudicatedCandidate = adjudicatedByIndex.get(index);
    if (adjudicatedCandidate) {
      const corrected = crossCheckOutcome(adjudicatedCandidate, rule.text);
      if (validateCompiledRule(corrected)) {
        stats.adjudicated += 1;
        result = { candidate: corrected, source: "adjudicated", cacheable: true };
      }
    }
    if (result) {
      // The optional single batch adjudication supplied a validated candidate.
    } else if (localValid && remoteValid && isDeepStrictEqual(localCandidate, remoteCandidate)) {
      stats.agreed += 1;
      result = { candidate: localCandidate, source: "agreed", cacheable: true };
    } else if (localValid && !remoteValid) {
      stats.fallback += 1;
      result = { candidate: localCandidate, source: "fallback", cacheable: true };
    } else if (remoteValid) {
      result = { candidate: remoteCandidate, source: "llm", cacheable: true };
    } else {
      stats.failed += 1;
      stats.fallback += 1;
      result = { candidate: neverMatchPlaceholder(rule.text), source: "fallback", cacheable: false };
    }
    if (result.cacheable && result.candidate && validateCompiledRule(result.candidate)) cacheSet(rule.text, result);
    compiledById.set(rule.id, { id: rule.id, priority: rule.priority, enabled: true, ...clone(result.candidate) });
    perRule.push({ id: rule.id, source: result.source, ms: Number((now() - started).toFixed(1)) });
  }
  const compiledRules = raw.rules.map((rule) => compiledById.get(rule.id));
  const compiled = {
    version: raw.version,
    default: clone(raw.default),
    rules: compiledRules.sort(ruleOrder)
  };
  return { compiled, perRule: perRule.sort((a, b) => {
    const ar = raw.rules.find((rule) => rule.id === a.id);
    const br = raw.rules.find((rule) => rule.id === b.id);
    return ar && br ? ruleOrder(ar, br) : (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  }) };
}

function compileRuleset(raw) {
  let key;
  try { key = JSON.stringify(raw); } catch { return Promise.resolve(null); }
  if (inflight.has(key)) {
    stats.cacheHits += 1;
    return inflight.get(key).then((result) => clone(result && result.compiled));
  }
  const deadline = now() + TOTAL_BUDGET_MS;
  const work = Promise.resolve().then(() => compileInternal(raw, deadline)).catch(() => {
    stats.failed += 1;
    return { compiled: null, perRule: [] };
  });
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ compiled: null, perRule: [] }), Math.max(0, deadline - now()));
  });
  const pending = Promise.race([work, timeout]).then((result) => {
    clearTimeout(timer);
    diagnosticSet(key, result);
    return result;
  }).finally(() => {
    if (inflight.get(key) === pending) inflight.delete(key);
  });
  inflight.set(key, pending);
  return pending.then((result) => clone(result && result.compiled));
}

async function compileDebug(raw) {
  let key;
  try { key = JSON.stringify(raw); } catch { return { compiled: null, perRule: [] }; }
  const wasCached = diagnostics.has(key) && Boolean(diagnostics.get(key).compiled);
  const compiled = await compileRuleset(raw);
  const info = diagnostics.get(key) || { perRule: [] };
  const perRule = wasCached
    ? info.perRule.map((item) => ({ id: item.id, source: "cache", ms: 0 }))
    : info.perRule.map((item) => ({ ...item }));
  return { compiled: clone(compiled), perRule };
}

module.exports = { compileRuleset, compileDebug, getStats };
