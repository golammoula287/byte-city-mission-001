const test = require("node:test");
const assert = require("node:assert/strict");
const server = require("../src/server");

test("GET /health returns service status", async (t) => {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());

  const address = server.address();
  const response = await fetch(`http://127.0.0.1:${address.port}/health`);

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: "ok" });

  const post = (body) => fetch(`http://127.0.0.1:${address.port}/decide`, { method: "POST", headers: { "content-type": "application/json" }, body });
  const malformed = await post("{");
  assert.equal(malformed.status, 400);
  assert.deepEqual(await malformed.json(), { error: "MALFORMED_JSON" });
  const large = await post(`"${"x".repeat(1024 * 1024)}"`);
  assert.equal(large.status, 413);
  assert.deepEqual(await large.json(), { error: "PAYLOAD_TOO_LARGE" });
});
