"use strict";

const { isDeepStrictEqual } = require("node:util");
const llm = require("./llm");
const fallback = require("./fallback");
const { validateCompiledRule } = require("./check");

const TOTAL_BUDGET_MS = 6500;
const RULE_TIMEOUT_MS = 5500;
const ADJUDICATION_RESERVE_MS = 900;
const rulesetPromises = new Map();
const ruleTextCache = new Map();
const ruleTextInflight = new Map();
const diagnostics = new Map();
let keyCursor = 0;
let stats = { cacheHits: 0, llm: 0, fallback: 0, agreed: 0, adjudicated: 0, failed: 0, rateLimited: 0 };
const latencies = [];
const MAX_LATENCIES = 2048;
const cooldowns = new Map();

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
  return { ...stats, p95ms: percentile95() };
}

function configuredKeys() {
  const many = String(process.env.GROQ_API_KEYS || "").split(",").map((key) => key.trim()).filter(Boolean);
  if (many.length) return [...new Set(many)];
  return process.env.GROQ_API_KEY ? [process.env.GROQ_API_KEY] : [];
}

function acquireOrder(keys, at = Date.now()) {
  if (!keys.length) return [];
  const offset = keyCursor++ % keys.length;
  const ordered = keys.slice(offset).concat(keys.slice(0, offset));
  const ready = ordered.filter((key) => (cooldowns.get(key) || 0) <= at);
  return ready.length ? ready : [];
}

async function providerCall(fn, args, deadline, allowFailover = true) {
  const keys = configuredKeys();
  const model = process.env.GROQ_MODEL;
  if (!keys.length || !model) return null;
  const ordered = acquireOrder(keys);
  if (!ordered.length) return null;
  const maxAttempts = allowFailover ? ordered.length : 1;
  for (let i = 0; i < maxAttempts; i += 1) {
    const remaining = deadline - now();
    if (remaining <= 40) return null;
    const key = ordered[i];
    const started = now();
    stats.llm += 1;
    const result = await fn(...args, { key, model, timeoutMs: Math.min(RULE_TIMEOUT_MS, remaining) });
    recordLatency(now() - started);
    if (result && result.ok) {
      cooldowns.delete(key);
      return result;
    }
    if (result && result.status === 429) {
      stats.rateLimited += 1;
      cooldowns.set(key, Date.now() + Math.max(1000, result.retryAfterMs || 1000));
    } else if (result && result.status >= 500) {
      cooldowns.set(key, Date.now() + 1000);
    } else if (!result || ![429].includes(result.status) && !(result.status >= 500)) {
      // Configuration, timeout, parse or client errors do not benefit from key rotation.
      return null;
    }
    if (deadline - now() <= 100) return null;
  }
  return null;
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

async function translate(text, deadline) {
  const started = now();
  const fallbackPromise = Promise.resolve().then(() => fallback.compileRule(text));
  const llmPromise = providerCall(llm.compileText, [text], deadline);
  const [localCandidate, remote] = await Promise.all([fallbackPromise, llmPromise]);
  const localValid = localCandidate && validateCompiledRule(localCandidate);
  let remoteCandidate = remote && remote.ok ? crossCheckOutcome(remote.candidate, text) : null;
  const remoteValid = remoteCandidate && validateCompiledRule(remoteCandidate);

  if (localValid && remoteValid && isDeepStrictEqual(localCandidate, remoteCandidate)) {
    stats.agreed += 1;
    return { candidate: clone(localCandidate), source: "agreed", ms: Number((now() - started).toFixed(1)) };
  }
  if (localValid && !remoteValid) {
    stats.fallback += 1;
    return { candidate: clone(localCandidate), source: "fallback", ms: Number((now() - started).toFixed(1)) };
  }
  if (!localValid && remoteValid) {
    return { candidate: clone(remoteCandidate), source: "llm", ms: Number((now() - started).toFixed(1)) };
  }
  if (localValid && remoteValid) {
    if (deadline - now() > ADJUDICATION_RESERVE_MS) {
      const adjudicated = await providerCall(llm.adjudicate, [text, localCandidate, remoteCandidate], deadline);
      if (adjudicated && adjudicated.ok) {
        let result = crossCheckOutcome(adjudicated.candidate, text);
        if (validateCompiledRule(result)) {
          stats.adjudicated += 1;
          return { candidate: clone(result), source: "adjudicated", ms: Number((now() - started).toFixed(1)) };
        }
      }
    }
    // On unresolved disagreement, preserve the validated LLM interpretation per team policy.
    return { candidate: clone(remoteCandidate), source: "llm", ms: Number((now() - started).toFixed(1)) };
  }
  stats.failed += 1;
  return { candidate: null, source: "failed", ms: Number((now() - started).toFixed(1)) };
}

function compileTextCached(text, deadline) {
  if (ruleTextCache.has(text)) {
    stats.cacheHits += 1;
    return Promise.resolve({ ...clone(ruleTextCache.get(text)), source: "cache", ms: 0 });
  }
  if (ruleTextInflight.has(text)) {
    stats.cacheHits += 1;
    return ruleTextInflight.get(text).then((result) => ({ ...clone(result), source: "cache", ms: 0 }));
  }
  const pending = translate(text, deadline).then((result) => {
    if (result.candidate) ruleTextCache.set(text, clone(result));
    return result;
  }).finally(() => ruleTextInflight.delete(text));
  ruleTextInflight.set(text, pending);
  return pending;
}

async function compileInternal(raw) {
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.rules) || !raw.default) return { compiled: null, perRule: [] };
  const deadline = now() + TOTAL_BUDGET_MS;
  const perRule = [];
  const compiledRules = await Promise.all(raw.rules.map(async (rule) => {
    if (!rule.enabled) {
      perRule.push({ id: rule.id, source: "cache", ms: 0 });
      return { id: rule.id, priority: rule.priority, enabled: false, when: null, then: null, stop: false };
    }
    if (typeof rule.text !== "string") {
      stats.failed += 1;
      perRule.push({ id: rule.id, source: "failed", ms: 0 });
      return null;
    }
    const result = await compileTextCached(rule.text, deadline);
    perRule.push({ id: rule.id, source: result.source, ms: result.ms });
    if (!result.candidate || deadline - now() <= 0) return null;
    return {
      id: rule.id,
      priority: rule.priority,
      enabled: true,
      when: clone(result.candidate.when),
      then: clone(result.candidate.then),
      stop: result.candidate.stop
    };
  }));
  if (compiledRules.some((rule) => !rule)) {
    return { compiled: null, perRule: perRule.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)) };
  }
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
  if (rulesetPromises.has(key)) {
    stats.cacheHits += 1;
    return rulesetPromises.get(key).then((result) => clone(result && result.compiled));
  }
  const pending = compileInternal(raw).then((result) => {
    diagnostics.set(key, result);
    if (!result.compiled) rulesetPromises.delete(key);
    return result;
  }).catch(() => {
    stats.failed += 1;
    rulesetPromises.delete(key);
    return { compiled: null, perRule: [] };
  });
  rulesetPromises.set(key, pending);
  return pending.then((result) => clone(result.compiled));
}

async function compileDebug(raw) {
  let key;
  try { key = JSON.stringify(raw); } catch { return { compiled: null, perRule: [] }; }
  const wasCached = diagnostics.has(key);
  const compiled = await compileRuleset(raw);
  const info = diagnostics.get(key) || { perRule: [] };
  const perRule = wasCached
    ? info.perRule.map((item) => ({ id: item.id, source: "cache", ms: 0 }))
    : info.perRule.map((item) => ({ ...item }));
  return { compiled: clone(compiled), perRule };
}

module.exports = { compileRuleset, compileDebug, getStats };
