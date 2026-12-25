import { test } from "node:test";
import assert from "node:assert/strict";
import { psTable, paneClis, outsideClis, matchSessions } from "../clis.js";

const LONG = "Rename the settings page and move its tests"; // over 40 characters
const table = psTable(`
  1     0 systemd
 10     1 tmux: server
100    10 fish
101   100 claude
200    10 claude
300    10 opencode
400    10 nvim
401   400 nvim
402   401 claude
500     1 foot
501   500 agy
`);
const panes = [
  "%1\t100\t/p\t\t\t\t✳ Claude Code",
  "%2\t200\t/p\told\t\t\t✳ Claude Code", // opened by the phone with "old", since switched to "new"
  `%3\t300\t/p\t\t\t\tOC | ${LONG.slice(0, 37)}…`,
  "%4\t400\t/p\t\t\t\tnvim",
  "%2\t200\t/p\told\t\t\t✳ Claude Code", // a grouped session lists it again
].join("\n");
const session = (agent, sessionId, title = "") => ({ agent, sessionId, title });
const claudeFile = (id) => ({ claude: JSON.stringify({ sessionId: id }), files: [] });
const match = (clis, sessions, traces) => Object.fromEntries(matchSessions(clis, sessions, new Map(traces), "pc"));

test("CLIs are found under a shell, as the pane's command and outside tmux, never inside Neovim", () => {
  assert.deepEqual(paneClis(panes, table).map((p) => [p.pane_id, p.kind, p.cli]), [["%1", "claude", 101], ["%2", "claude", 200], ["%3", "opencode", 300]]);
  assert.deepEqual(outsideClis(table), [{ kind: "agy", cli: 501, procs: [501] }]);
});

test("each session is matched to the CLI that runs it now", () => {
  const clis = [...paneClis(panes, table), ...outsideClis(table)];
  const sessions = [
    ...["first", "old", "new", "in-nvim"].map((id) => session("claude_code", id)),
    session("opencode", "long", LONG),
    session("opencode", "other", "Another name"),
    session("agy", "conv"),
  ];
  const traces = [[101, claudeFile("first")], [200, { ...claudeFile("new"), files: ["/tmp/claude-1000/-p/old/tasks"] }], [402, claudeFile("in-nvim")], [501, { claude: "", files: ["/h/conversations/conv.db"] }]];
  assert.deepEqual(match(clis, sessions, traces), {
    first: { pane: "p1", pid: 101 },
    new: { pane: "p2", pid: 200 }, // not "old", its pane's label
    long: { pane: "p3", pid: 300 }, // OpenCode cut its name in the pane title
    conv: { pane: null, pid: 501 },
  });
});

test("the pane's label counts while Claude Code hasn't written its file", () => {
  assert.deepEqual(match(paneClis(panes, table), [session("claude_code", "old")], []), { old: { pane: "p2", pid: 200 } });
});
