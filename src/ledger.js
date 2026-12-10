"use strict";

// Ledger for one night: available balances, holds, hourly analyst capacity, freezes and
// confirmed-fraud payees (Problem Statement §10).
//
// The engine never writes these fields directly. It first PLANS an event's effects as a list of
// simple operations, then commits them with applyOps() in one synchronous block (atomic commit,
// docs/CONTRACTS.md §7). Planning reads state; only applyOps() writes it.
//
// Accounting identity kept per account (checked by checkInvariant):
//   available = opening + credits - debits - openHolds
//   credits   = money in + INTERNAL receipts (approve or LEGIT capture)
//   debits    = approved money out + captured holds
//   openHolds = amounts reserved by holds that are still OPEN

function createLedger(config) {
  const accounts = new Set();
  const balance = new Map();
  const counters = new Map();
  for (const a of config.accounts) {
    accounts.add(a.account_id);
    balance.set(a.account_id, a.balance);
    counters.set(a.account_id, { opening: a.balance, credits: 0, debits: 0, openHolds: 0 });
  }
  return {
    accounts,
    balance, // Map<accountId, available balance>
    counters, // Map<accountId, {opening, credits, debits, openHolds}>
    frozen: new Set(),
    holds: new Map(), // Map<seq, {accountId, amount, toAccount, state: "OPEN"|"RELEASED"|"CAPTURED"}>
    holdsUsed: new Map(), // Map<"YYYY-MM-DDTHH", number of final HOLDs in that Dhaka hour>
    confirmedFraud: new Set(), // payee account ids confirmed as fraudsters by a FRAUD verdict
  };
}

// ts is always "YYYY-MM-DDTHH:MM:SS+06:00", i.e. already the Dhaka clock; the date is part of the key,
// so 23:xx and 00:xx of the next day are different hours.
function hourKey(ts) {
  return ts.slice(0, 13);
}

function available(night, accountId) {
  return night.balance.has(accountId) ? night.balance.get(accountId) : 0;
}

function holdsUsedIn(night, hour) {
  return night.holdsUsed.get(hour) || 0;
}

function isOpenHold(night, seq) {
  const h = night.holds.get(seq);
  return Boolean(h && h.state === "OPEN");
}

function counterOf(night, accountId) {
  let c = night.counters.get(accountId);
  if (!c) {
    c = { opening: 0, credits: 0, debits: 0, openHolds: 0 };
    night.counters.set(accountId, c);
  }
  return c;
}

function addBalance(night, accountId, delta) {
  night.balance.set(accountId, available(night, accountId) + delta);
}

// Operations (all fields validated by the planner before commit):
//   { kind: "credit",  account, amount }
//   { kind: "debit",   account, amount }
//   { kind: "hold",    seq, account, amount, toAccount, hour }
//   { kind: "release", seq }            FRAUD on an OPEN hold
//   { kind: "capture", seq }            LEGIT on an OPEN hold (credits toAccount if INTERNAL)
//   { kind: "freeze",  account }
//   { kind: "confirmFraud", payee }
function applyOps(night, ops) {
  for (const op of ops) applyOp(night, op);
}

function applyOp(night, op) {
  switch (op.kind) {
    case "credit":
      addBalance(night, op.account, op.amount);
      counterOf(night, op.account).credits += op.amount;
      return;
    case "debit":
      addBalance(night, op.account, -op.amount);
      counterOf(night, op.account).debits += op.amount;
      return;
    case "hold":
      addBalance(night, op.account, -op.amount);
      counterOf(night, op.account).openHolds += op.amount;
      night.holds.set(op.seq, {
        accountId: op.account,
        amount: op.amount,
        toAccount: op.toAccount,
        state: "OPEN",
      });
      night.holdsUsed.set(op.hour, holdsUsedIn(night, op.hour) + 1);
      return;
    case "release": {
      const h = night.holds.get(op.seq);
      h.state = "RELEASED";
      addBalance(night, h.accountId, h.amount);
      counterOf(night, h.accountId).openHolds -= h.amount;
      return;
    }
    case "capture": {
      const h = night.holds.get(op.seq);
      h.state = "CAPTURED";
      const c = counterOf(night, h.accountId);
      c.openHolds -= h.amount;
      c.debits += h.amount;
      if (h.toAccount) {
        // Money in is always credited, even into a frozen account.
        addBalance(night, h.toAccount, h.amount);
        counterOf(night, h.toAccount).credits += h.amount;
      }
      return;
    }
    case "freeze":
      night.frozen.add(op.account);
      return;
    case "confirmFraud":
      night.confirmedFraud.add(op.payee);
      return;
    default:
      // Unreachable: the planner only builds the kinds above.
      return;
  }
}

// Returns a list of human-readable violations; empty when the books balance.
function checkInvariant(night) {
  const problems = [];
  for (const [accountId, c] of night.counters) {
    const avail = available(night, accountId);
    const expected = c.opening + c.credits - c.debits - c.openHolds;
    if (avail !== expected) {
      problems.push(`${accountId}: available ${avail} != opening ${c.opening} + credits ${c.credits} - debits ${c.debits} - openHolds ${c.openHolds}`);
    }
    if (avail < 0) problems.push(`${accountId}: negative available balance ${avail}`);
    if (c.openHolds < 0) problems.push(`${accountId}: negative open holds ${c.openHolds}`);
  }
  const openSum = new Map();
  for (const h of night.holds.values()) {
    if (h.state === "OPEN") openSum.set(h.accountId, (openSum.get(h.accountId) || 0) + h.amount);
  }
  for (const [accountId, c] of night.counters) {
    const s = openSum.get(accountId) || 0;
    if (s !== c.openHolds) problems.push(`${accountId}: open holds ${s} != counter ${c.openHolds}`);
  }
  return problems;
}

module.exports = {
  createLedger,
  hourKey,
  available,
  holdsUsedIn,
  isOpenHold,
  applyOps,
  checkInvariant,
};
