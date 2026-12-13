import { test } from "node:test";
import assert from "node:assert/strict";
import { allowed, AGENT_NAME, SESSION_ID } from "../guard.js";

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
  // a rebound page's own GET (no Origin) naming the tailnet in X-Forwarded-Host
  assert.ok(!allowed({ host: "evil.example:7681", "x-forwarded-host": ts }, 7681));
});

test("agent names and session ids from the phone can't become a CLI flag", () => {
  assert.ok(AGENT_NAME.test("claude_code") && AGENT_NAME.test("agy"));
  assert.ok(SESSION_ID.test("0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0") && SESSION_ID.test("ses_3f2A.b:c"));
  for (const bad of ["", "--help", "-x", "a b", "a;rm", "a\n", "x".repeat(201)]) assert.ok(!SESSION_ID.test(bad), bad);
  for (const bad of ["", "a b", "a/b", "x".repeat(65)]) assert.ok(!AGENT_NAME.test(bad), bad);
});
