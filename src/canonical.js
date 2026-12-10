"use strict";

function normalize(value, top = false) {
  if (Array.isArray(value)) return value.map((item) => normalize(item));
  if (value && typeof value === "object") {
    const out = Object.create(null);
    for (const key of Object.keys(value).sort()) {
      if (top && key === "received_at") continue;
      out[key] = normalize(value[key]);
    }
    return out;
  }
  return value;
}

function canonical(obj) {
  return JSON.stringify(normalize(obj, true));
}

module.exports = { canonical };
