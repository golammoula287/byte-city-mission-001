"use strict";

const { canonical } = require("./canonical");
const engine = require("./engine");
let compiler;
try { compiler = require("./compiler"); } catch { compiler = null; }
const records = new Map();
const IDLE_TTL_MS = 2 * 60 * 60 * 1000;
const own = (o, k) => Object.hasOwn(o, k);
const error = (status, code) => ({ status, body: { error: code } });
const ackFailure = () => error(500, "INTERNAL_ERROR");

function accountError(record, event) {
  if (["TRANSFER", "MFS_CASHOUT", "CARD_TXN", "BILL_PAY", "SALARY_CREDIT", "REMITTANCE_IN"].includes(event.type)) {
    const accounts = new Set(record.config.accounts.map((a) => a.account_id));
    if (!accounts.has(event.account_id)) return "UNKNOWN_ACCOUNT";
    if (event.type === "TRANSFER" && event.rail === "INTERNAL" && !accounts.has(event.counterparty.account_id)) return "UNKNOWN_ACCOUNT";
  }
  return null;
}
function pendingSeqs(r) { return [...r.slots].filter(([, s]) => s.state === "PENDING").map(([q]) => q); }
function sweepIdleSessions(now = Date.now()) {
  for (const [id, r] of records) {
    if (!r.running && pendingSeqs(r).length === 0 && now - r.lastActivityAt >= IDLE_TTL_MS) records.delete(id);
  }
}
const sweepTimer = setInterval(sweepIdleSessions, 5 * 60 * 1000);
sweepTimer.unref();
function freezeBody(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freezeBody(child);
    Object.freeze(value);
  }
  return value;
}
function cancelGap(r) { if (r.gapTimer) clearTimeout(r.gapTimer.handle); r.gapTimer = null; }
function armGapTimerIfNeeded(r) {
  if (r.gapTimer || r.running || r.slots.has(r.nextSeq)) return;
  if (!pendingSeqs(r).some((q) => q > r.nextSeq)) return;
  const forSeq = r.nextSeq;
  r.gapTimer = { forSeq, handle: setTimeout(() => onGapTimeout(r, forSeq), r.gapTimeoutMs) };
}
function onGapTimeout(r, forSeq) {
  r.gapTimer = null;
  if (r.running || r.nextSeq !== forSeq || r.slots.has(forSeq)) { void schedule(r); return; }
  const higher = pendingSeqs(r).filter((q) => q > r.nextSeq);
  if (!higher.length) return;
  const low = Math.min(...higher);
  r.nextSeq = low;
  void schedule(r);
}
async function runEngine(r, event) {
  try {
    if (event.type === "SESSION_START") {
      const result = await engine.startNight(event);
      r.night = result.night;
      return { status: result.status, body: result.body };
    }
    return await engine.processEvent(r.night, event);
  } catch (err) {
    console.error("[sessions] engine failure:", err && err.message);
    return ackFailure();
  }
}
async function schedule(r) {
  if (r.running) return;
  r.running = true;
  try {
    while (r.slots.get(r.nextSeq)?.state === "PENDING") {
      cancelGap(r);
      const slot = r.slots.get(r.nextSeq);
      slot.state = "PROCESSING";
      const res = await runEngine(r, slot.event);
      Object.assign(slot, { state: "COMPLETED", status: res.status, body: freezeBody(res.body), event: null });
      slot.resolve({ status: res.status, body: res.body });
      r.nextSeq += 1;
    }
  } finally { r.running = false; }
  armGapTimerIfNeeded(r);
}

async function handleEvent(event) {
  let r = records.get(event.session_id);
  const isStart = event.type === "SESSION_START";
  if (!r && !isStart) return error(400, "UNKNOWN_SESSION");
  if (r) {
    const account = accountError(r, event);
    if (account) return error(400, account);
  }
  if (!r) {
    if (event.seq !== 1) return error(400, "UNKNOWN_SESSION");
    r = { id: event.session_id, config: event.config, night: null, gapTimeoutMs: event.config.gap_timeout_ms, nextSeq: 1, slots: new Map(), running: false, gapTimer: null, lastActivityAt: Date.now() };
    records.set(event.session_id, r);
  }
  const canon = canonical(event);
  const slot = r.slots.get(event.seq);
  if (slot) {
    if (slot.state === "SKIPPED") return error(409, "STALE_SEQ");
    if (slot.canon !== canon) return error(409, "PAYLOAD_MISMATCH");
    r.lastActivityAt = Date.now();
    if (slot.state === "COMPLETED") return { status: slot.status, body: slot.body };
    return await slot.done;
  }
  if (event.seq < r.nextSeq) return error(409, "STALE_SEQ");
  r.lastActivityAt = Date.now();
  let resolve;
  const done = new Promise((res) => { resolve = res; });
  const newSlot = { state: "PENDING", canon, event, type: event.type, done, resolve };
  r.slots.set(event.seq, newSlot);
  if ((isStart || event.type === "RULES_UPDATE") && compiler && typeof compiler.compileRuleset === "function") {
    try { Promise.resolve(compiler.compileRuleset(isStart ? event.config.rules : event.rules)).catch((err) => console.error("[sessions] early compile failed:", err && err.message)); }
    catch (err) { console.error("[sessions] early compile failed:", err && err.message); }
  }
  void schedule(r);
  return await done;
}

function getNight(sessionId) { return records.get(sessionId)?.night; }
function getSession(sessionId) { return records.get(sessionId); }
module.exports = { handleEvent, getNight, getSession, sweepIdleSessions, _records: records };
