"use strict";

require("dotenv").config({ quiet: true });

const http = require("node:http");
const { validateEvent } = require("./validate");
const sessions = require("./sessions");
const PORT = Number(process.env.PORT) || 3000;
const BODY_LIMIT = 1024 * 1024;
const REQUEST_DEADLINE_MS = 7800;

function send(response, status, body) {
  if (response.destroyed || response.writableEnded) return;
  response.writeHead(status, { "Content-Type": "application/json" });
  response.end(JSON.stringify(body));
}
function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let rejected = false;
    request.on("data", (chunk) => {
      if (rejected) return;
      size += chunk.length;
      if (size > BODY_LIMIT) {
        rejected = true;
        reject(Object.assign(new Error("body too large"), { code: "BODY_TOO_LARGE" }));
        request.resume();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
    request.on("aborted", () => reject(new Error("request aborted")));
  });
}

const server = http.createServer(async (request, response) => {
  if (request.method === "GET" && request.url === "/health") return send(response, 200, { status: "ok" });
  if (request.method !== "POST" || request.url !== "/decide") return send(response, 404, { error: "Not Found" });
  let deadlineTimer;
  try {
    deadlineTimer = setTimeout(() => send(response, 504, { error: "DEADLINE_EXCEEDED" }), REQUEST_DEADLINE_MS);
    const raw = await readBody(request);
    let event;
    try { event = JSON.parse(raw); }
    catch { return send(response, 400, { error: "MALFORMED_JSON" }); }
    const invalid = validateEvent(event);
    if (invalid) return send(response, invalid.status, { error: invalid.error });
    const result = await sessions.handleEvent(event);
    send(response, result.status, result.body);
  } catch (err) {
    if (err && err.code === "BODY_TOO_LARGE") send(response, 413, { error: "PAYLOAD_TOO_LARGE" });
    else {
      console.error("[server] request failure:", err && err.message);
      send(response, 500, { error: "INTERNAL_ERROR" });
    }
  } finally { clearTimeout(deadlineTimer); }
});

process.on("uncaughtException", (error) => {
  console.error("[process] uncaughtException:", error && error.name ? error.name : "unknown error");
});
process.on("unhandledRejection", (reason) => {
  console.error("[process] unhandledRejection:", reason instanceof Error ? reason.name : typeof reason);
});

server.requestTimeout = REQUEST_DEADLINE_MS;
server.headersTimeout = 10000;
if (require.main === module) server.listen(PORT, () => console.log(`Server listening on port ${PORT}`));
module.exports = server;
