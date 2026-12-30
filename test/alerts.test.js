import { test } from "node:test";
import assert from "node:assert/strict";
import { alertsFor } from "../alerts.js";

const kinds = (alerts) => alerts.map((a) => `${a.agent.id} ${a.kind}`);

test("needs you when an agent starts waiting, finished when it goes done", () => {
  const last = new Map();
  assert.deepEqual(kinds(alertsFor(last, [{ id: "a", status: "working" }], 0)), []);
  assert.deepEqual(kinds(alertsFor(last, [{ id: "a", status: "waiting" }], 2000)), ["a waiting"]);
  assert.deepEqual(kinds(alertsFor(last, [{ id: "a", status: "waiting" }], 4000)), []);
  assert.deepEqual(kinds(alertsFor(last, [{ id: "a", status: "done" }], 6000)), ["a done"]);
  assert.deepEqual(kinds(alertsFor(last, [{ id: "a", status: "done" }], 8000)), []);
});

test("an approval asked after the turn needs you, and answering it is no finished turn", () => {
  const last = new Map();
  const at = (status, working, now) => kinds(alertsFor(last, [{ id: "a", status, working }], now));
  at("done", false, 0);
  assert.deepEqual(at("waiting", false, 5000), ["a waiting"]);
  assert.deepEqual(at("waiting", false, 10000), []);
  assert.deepEqual(at("done", false, 15000), []);
  // a turn that ends while its approval is still open did finish
  at("working", true, 40000);
  assert.deepEqual(at("waiting", true, 45000), ["a waiting"]);
  assert.deepEqual(at("waiting", false, 50000), []);
  assert.deepEqual(at("done", false, 55000), ["a done"]);
  // as does one that starts while such an approval waits
  at("waiting", false, 80000);
  at("waiting", true, 85000);
  assert.deepEqual(at("done", false, 90000), ["a done"]);
});

test("nothing for agents already there when the server starts", () => {
  assert.deepEqual(kinds(alertsFor(new Map(), [{ id: "a", status: "waiting" }, { id: "b", status: "done" }], 0)), []);
});

test("the same alert again within 20 s is dropped; a Neovim's popup is one 'needs you'", () => {
  const last = new Map();
  const sent = new Map();
  const nv = (id, status) => ({ id, status, kind: "nvim" });
  alertsFor(last, [nv("9-1", "working"), nv("9-2", "working")], 0, sent);
  // one popup makes both busy chats of Neovim 9 wait: one alert
  assert.deepEqual(kinds(alertsFor(last, [nv("9-1", "waiting"), nv("9-2", "waiting")], 2000, sent)), ["9-1 waiting"]);
  // the next part of the question, a check caught between the two: no second alert
  alertsFor(last, [nv("9-1", "working"), nv("9-2", "working")], 4000, sent);
  assert.deepEqual(kinds(alertsFor(last, [nv("9-1", "waiting"), nv("9-2", "working")], 6000, sent)), []);
  // each chat finishing is its own alert, and a flicker back to done right after is not
  assert.deepEqual(kinds(alertsFor(last, [nv("9-1", "done"), nv("9-2", "done")], 8000, sent)), ["9-1 done", "9-2 done"]);
  alertsFor(last, [nv("9-1", "working"), nv("9-2", "done")], 10000, sent);
  assert.deepEqual(kinds(alertsFor(last, [nv("9-1", "done"), nv("9-2", "done")], 12000, sent)), []);
  // later on, a new question alerts again
  alertsFor(last, [nv("9-1", "working"), nv("9-2", "done")], 30000, sent);
  assert.deepEqual(kinds(alertsFor(last, [nv("9-1", "waiting"), nv("9-2", "done")], 32000, sent)), ["9-1 waiting"]);
});

test("a second 'needs you' within 20 s comes late, not never, and once per Neovim", () => {
  const last = new Map();
  const sent = new Map();
  const nv = (id, status) => ({ id, status, kind: "nvim" });
  const check = (now, a, b) => kinds(alertsFor(last, [nv("9-1", a), nv("9-2", b)], now, sent));
  check(0, "working", "working");
  assert.deepEqual(check(2000, "waiting", "waiting"), ["9-1 waiting"]);
  check(6000, "working", "working"); // answered
  for (let now = 14000; now < 22000; now += 2000) assert.deepEqual(check(now, "waiting", "waiting"), []);
  assert.deepEqual(check(22000, "waiting", "waiting"), ["9-1 waiting"]);
  assert.deepEqual(check(24000, "waiting", "waiting"), []);
  // the first chat finishes and the other one asks: that is late too
  assert.deepEqual(check(26000, "done", "working"), ["9-1 done"]);
  assert.deepEqual(check(28000, "done", "waiting"), []);
  assert.deepEqual(check(42000, "done", "waiting"), ["9-2 waiting"]);
  // both answered long ago: no alert left over
  assert.deepEqual(check(44000, "done", "done"), ["9-2 done"]);
  assert.deepEqual(check(90000, "done", "done"), []);
});

test("a missed check keeps the status; a minute away forgets it", () => {
  const last = new Map();
  alertsFor(last, [{ id: "chat", status: "working" }, { id: "p5", status: "working" }], 0);
  alertsFor(last, [{ id: "p5", status: "working" }], 2000); // the chat's Neovim was busy
  assert.deepEqual(kinds(alertsFor(last, [{ id: "chat", status: "done" }], 4000)), ["chat done"]);
  alertsFor(last, [], 70000); // tmux restarted: p5 gone for over a minute
  assert.deepEqual(kinds(alertsFor(last, [{ id: "p5", status: "done" }], 72000)), []); // a new CLI reuses %5
});
