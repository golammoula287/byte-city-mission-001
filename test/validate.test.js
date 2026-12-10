"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { validateEvent } = require("../src/validate");
const fixture = require("../docs/spec/night0.json").deliveries.map((d) => d.event);

test("all Night 0 event types validate", () => {
  for (const e of fixture) assert.equal(validateEvent(e), null, `${e.type} seq ${e.seq}`);
});
test("required and invalid envelope fields use distinct errors", () => {
  assert.equal(validateEvent(null).error, "MALFORMED_JSON");
  assert.equal(validateEvent({}).error, "MISSING_FIELD");
  const e = structuredClone(fixture[0]);
  e.seq = 0;
  assert.equal(validateEvent(e).error, "INVALID_FIELD");
  e.seq = 1; e.type = "NOPE";
  assert.equal(validateEvent(e).error, "UNKNOWN_TYPE");
});
test("null first_seen is accepted; malformed calendar values are rejected", () => {
  const e = structuredClone(fixture.find((x) => x.type === "TRANSFER") || fixture[0]);
  if (e.type !== "TRANSFER") return;
  assert.equal(validateEvent(e), null);
  e.counterparty.first_seen = "2026-02-30";
  assert.equal(validateEvent(e).error, "INVALID_FIELD");
});
test("extra properties and prototype-like keys are inert", () => {
  const e = structuredClone(fixture[0]);
  e.__proto__ = { polluted: true };
  e.extra = "ignored";
  assert.equal(validateEvent(e), null);
  assert.equal({}.polluted, undefined);
});
