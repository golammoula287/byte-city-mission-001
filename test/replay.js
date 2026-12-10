"use strict";

const fs = require("node:fs/promises");
const { randomUUID } = require("node:crypto");

function comparable(expected, actual) {
  const mismatches = [];
  const check = (field, a, b) => { if (JSON.stringify(a) !== JSON.stringify(b)) mismatches.push({ field, expected: a, got: b }); };
  check("status", expected.status, actual.status);
  const eb = expected.body || {}, ab = actual.body || {};
  if (expected.status !== 200) check("error", eb.error, ab.error);
  else {
    for (const k of ["decision", "reason_codes", "matched_rules", "actions"]) check(k, eb[k], ab[k]);
    if (Object.hasOwn(eb, "balance_after")) check("balance_after", eb.balance_after, ab.balance_after);
    for (const k of Object.keys(eb.facts || {})) check(`facts.${k}`, eb.facts[k], (ab.facts || {})[k]);
  }
  return mismatches;
}
async function main() {
  const args = process.argv.slice(2), file = args[0];
  if (!file) throw new Error("usage: node test/replay.js <night.json> [--base URL]");
  const baseAt = args.indexOf("--base"), base = baseAt >= 0 ? args[baseAt + 1] : "http://localhost:3000";
  const night = JSON.parse(await fs.readFile(file, "utf8"));
  const sessionId = `replay-${randomUUID()}`;
  const deliveries = night.deliveries;
  for (const d of deliveries) d.event.session_id = sessionId;
  let waveIndex = 0, passed = 0, total = 0, maxMs = 0, failed = false;
  async function deliver(d) {
    const start = performance.now();
    let response;
    try { response = await fetch(`${base.replace(/\/$/, "")}/decide`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(d.event) }); }
    catch (e) { return { status: 0, body: { error: String(e) }, latency: performance.now() - start }; }
    let body; try { body = await response.json(); } catch { body = null; }
    return { status: response.status, body, latency: performance.now() - start };
  }
  for (let i = 0; i < deliveries.length;) {
    const d = deliveries[i];
    if (d.wave === "seq") {
      const got = await deliver(d); total++; maxMs = Math.max(maxMs, got.latency);
      const mismatches = comparable(d, got);
      if (!mismatches.length) passed++; else { failed = true; for (const m of mismatches) console.error(`seq ${d.event.seq} ${m.field}: expected ${JSON.stringify(m.expected)}, got ${JSON.stringify(m.got)}`); }
      i++; continue;
    }
    let end = i + 1;
    while (end < deliveries.length && deliveries[end].wave === d.wave && deliveries[end].block === d.block) end++;
    const run = deliveries.slice(i, end);
    let ordered = run;
    if (d.wave === "ooo") {
      const wave = (night.waves || []).filter((w) => w.kind === "ooo")[waveIndex++];
      if (wave && Array.isArray(wave.order)) {
        const bySeq = new Map();
        for (const item of run) { const arr = bySeq.get(item.event.seq) || []; arr.push(item); bySeq.set(item.event.seq, arr); }
        ordered = [];
        for (const seq of wave.order) { const arr = bySeq.get(seq); if (arr && arr.length) ordered.push(arr.shift()); }
        for (const arr of bySeq.values()) ordered.push(...arr);
      }
    }
    const answers = [];
    for (const item of ordered) { answers.push(deliver(item)); await new Promise((r) => setTimeout(r, 30)); }
    const resolved = await Promise.all(answers);
    for (let j = 0; j < ordered.length; j++) {
      total++; const got = resolved[j], expected = ordered[j]; maxMs = Math.max(maxMs, got.latency);
      const mismatches = comparable(expected, got);
      if (!mismatches.length) passed++; else { failed = true; for (const m of mismatches) console.error(`seq ${expected.event.seq} ${m.field}: expected ${JSON.stringify(m.expected)}, got ${JSON.stringify(m.got)}`); }
    }
    i = end;
  }
  console.log(`${passed}/${total} checks passed`);
  console.log(`max response latency: ${maxMs.toFixed(1)} ms`);
  if (failed) process.exitCode = 1;
}
if (require.main === module && process.argv.length >= 3) main().catch((err) => { console.error(err.message); process.exitCode = 1; });
module.exports = { comparable };
