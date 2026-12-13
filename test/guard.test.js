import { test } from "node:test";
import assert from "node:assert/strict";
import { allowed } from "../guard.js";

const ts = "desk.tail1234.ts.net";

test("same-origin requests from localhost and the tailnet pass", () => {
  assert.ok(allowed({ host: "127.0.0.1:7681" }, 7681));
  assert.ok(allowed({ host: "localhost:7681", origin: "http://localhost:7681" }, 7681));
  assert.ok(allowed({ host: ts, origin: `https://${ts}` }, 7681));
  assert.ok(allowed({ host: "127.0.0.1:7681", "x-forwarded-host": ts, origin: `https://${ts}` }, 7681));
});

test("other sites and rebound hosts are refused", () => {
  assert.ok(!allowed({ host: "127.0.0.1:7681", origin: "https://evil.example" }, 7681));
  assert.ok(!allowed({ host: "evil.example", origin: "https://evil.example" }, 7681));
  assert.ok(!allowed({ host: "127.0.0.1:9999" }, 7681));
  assert.ok(!allowed({ host: `${ts}.evil.example` }, 7681));
  assert.ok(!allowed({}, 7681));
});
