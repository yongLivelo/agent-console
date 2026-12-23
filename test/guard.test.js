import { test } from "node:test";
import assert from "node:assert/strict";
import { allowed, peerUid, trusted, AGENT_NAME, SESSION_ID } from "../guard.js";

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

test("the account behind a connection is read from Linux's own list", () => {
  const table = `  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
   0: 0100007F:1E01 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 4749 1 0
   1: 0100007F:1E01 0100007F:9C40 01 00000000:00000000 00:00000000 00000000  1000        0 4750 1 0
   2: 0100007F:9C40 0100007F:1E01 01 00000000:00000000 00:00000000 00000000  1001        0 4751 1 0
   3: 0100007F:9C41 0100007F:1E01 06 00000000:00000000 00:00000000 00000000     0        0 0 3 0
   4: 0000000000000000FFFF00000100007F:9C42 0000000000000000FFFF00000100007F:1E01 01 00000000:00000000 00:00000000 00000000  1002        0 4752 1 0
`;
  assert.equal(peerUid(table, 40000, 7681), 1001); // the client's end, not ours (1000)
  assert.equal(peerUid(table, 40001, 7681), null); // closed: listed as root's, whoever it was
  assert.equal(peerUid(table, 40002, 7681), 1002); // IPv4 through an IPv6 socket
  assert.equal(peerUid(table, 40003, 7681), null);
});

test("only this account and other tailnet devices, not other accounts on this PC", () => {
  const own = ["127.0.0.1", "192.168.1.5", "100.100.1.1", "fd7a:115c:a1e0::1"];
  assert.ok(trusted(1000, 1000, undefined, own));
  assert.ok(trusted(0, 1000, "100.100.2.2", own)); // the phone, through tailscale serve
  assert.ok(trusted(0, 1000, "fd7a:115c:a1e0::2", own));
  assert.ok(!trusted(1001, 1000, undefined, own));
  assert.ok(!trusted(1001, 1000, "100.100.2.2", own)); // a header it made up
  assert.ok(!trusted(null, 1000, "100.100.2.2", own));
  // another account here opening the ts.net address, from any address a program here can use
  for (const ip of [...own, "127.5.5.5", "::1", "::ffff:100.100.1.1", undefined]) assert.ok(!trusted(0, 1000, ip, own), ip);
  assert.ok(!trusted(0, 1000, "203.0.113.9", own)); // tailscale funnel: the internet
});

test("agent names and session ids from the phone can't become a CLI flag", () => {
  assert.ok(AGENT_NAME.test("claude_code") && AGENT_NAME.test("agy"));
  assert.ok(SESSION_ID.test("0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0") && SESSION_ID.test("ses_3f2A.b:c"));
  for (const bad of ["", "--help", "-x", "a b", "a;rm", "a\n", "x".repeat(201)]) assert.ok(!SESSION_ID.test(bad), bad);
  for (const bad of ["", "a b", "a/b", "x".repeat(65)]) assert.ok(!AGENT_NAME.test(bad), bad);
});
