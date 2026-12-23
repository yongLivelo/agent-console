// sessions.js in a real Neovim (--clean): against a fake codecompanion-agents.nvim whose locals have
// the real names (list, open, new, close, delete, jobs, drawing a loaded history, an older plugin), and against the
// installed plugin, so a rename there fails here instead of on the phone.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as SESSIONS from "../sessions.js";

const WORKING = "local function working(c) return c.current_request and true or false end\n"; // as server.js's FIND

function runLua(lua, files, extraArgs = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sessions-test-"));
  try {
    for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
    fs.writeFileSync(path.join(dir, "t.lua"), lua);
    return JSON.parse(execFileSync("nvim", ["--headless", "--clean", ...extraArgs, "-l", path.join(dir, "t.lua"), dir], { encoding: "utf8", timeout: 20000 }));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const FAKE = `
local dir = arg[1]
local function snippet(name) return table.concat(vim.fn.readfile(dir .. "/" .. name, "b"), "\\n") end
local log = {}
local config = { agents = { { name = "claude_code", label = "Claude Code" }, { name = "codex", label = "Codex" }, { name = "agy", label = "agy" } } }
local open_chat = { bufnr = 7, current_request = true }
local deletable = true
local lister = {}
local function chats_by_session() return { s1 = open_chat } end
local function agent_available(name) return name ~= "codex" end
local function can_delete() return deletable end
local function delete_session(name, id)
  local _ = can_delete
  table.insert(log, "delete " .. name .. " " .. id)
  return deletable and "ok" or "unsupported"
end
local function collect_sessions(on_done)
  local _ = { chats_by_session, agent_available }
  vim.schedule(function()
    on_done({
      { agent = config.agents[1], session = { sessionId = "s1", title = "One", updatedAt = "2026-12-12T10:00:00Z" }, chat = open_chat },
      { agent = config.agents[1], session = { sessionId = "s2" } },
    })
  end)
end
local listers = { claude_code = lister }
local function render_loaded(c) c._loaded = nil; table.insert(log, "drawn " .. c.bufnr) end
local function load_into() local _ = render_loaded end
local function warm_listers() table.insert(log, "warm") end
local busy -- set: the open chat can't make way (one chat per Neovim)
local function occupied() return busy, open_chat end
local function chat_for(name, l)
  if occupied() then return nil, busy end
  table.insert(log, "chat_for " .. name .. (l == lister and " lister" or ""))
  return { bufnr = 9 }
end
local function show_chat() end
local function open_session(item, opts, on_done)
  local _ = { show_chat, chat_for, listers, load_into, warm_listers }
  if busy and not item.chat then return nil, busy end
  table.insert(log, ("open %s %s show=%s chat=%s"):format(item.agent.name, item.session.sessionId, tostring(opts.show), item.chat and item.chat.bufnr or "none"))
  local chat = item.chat or { bufnr = 8 }
  vim.schedule(function() on_done(item.session.sessionId ~= "bad", item.session.sessionId == "bad" and "unsure" or nil) end)
  return chat
end
local function close_items(items, on_done)
  for _, it in ipairs(items) do table.insert(log, "close " .. it.bufnr) end
  vim.schedule(on_done)
end
local M = {}
function M.sessions()
  local _ = { config, collect_sessions, open_session, close_items, delete_session }
end
package.loaded["codecompanion_agents"] = M
package.loaded["codecompanion.utils.async"] = { sync = function(f) return function() coroutine.wrap(f)() end end }

local function call(name, ...) return load(snippet(name))(...) end
-- run a snippet; a job is waited for as server.js does
local function run(name, ...)
  local r = call(name, ...)
  if type(r) ~= "table" or r.job == nil then return r end
  local result
  vim.wait(2000, function()
    local j = call("JOB", r.job)
    if j.done then result = j.result end
    return j.done
  end, 10)
  return { result = result, info = r.info, again = call("JOB", r.job).result.result }
end

local out = {}
out.list = run("LIST").result
out.open = run("OPEN", "claude_code", "s2", "")
out.open_open = run("OPEN", "claude_code", "s1", "One").result
out.open_bad = run("OPEN", "claude_code", "bad", "").result
out.open_unknown = call("OPEN", "nope", "s1", "")
out.new = call("NEW", "claude_code")
out.new_unavailable = call("NEW", "codex")
out.close = run("CLOSE", 7).result
out.delete = run("DELETE", "claude_code", "s1").result
deletable = false
out.unsupported = run("DELETE", "claude_code", "s2").result
out.where = call("WHERE", "s1")
busy = "Claude Code has an unsent prompt: send or clear it first"
out.new_occupied = call("NEW", "claude_code")
out.open_occupied = run("OPEN", "claude_code", "s2", "")
out.where_occupied = { call("WHERE", "s2").occupied, call("WHERE", "s1").occupied }
busy = nil
local loaded = { bufnr = 5, _loaded = {} }
load(snippet("DRAW") .. " draw_loaded(...)")(loaded)
out.log = log
-- a Neovim still running a plugin from before delete_session: everything else works
M.sessions = function() local _ = { config, collect_sessions, open_session, close_items, can_delete } end
out.old = call("DELETE", "claude_code", "s1")
out.old_list = run("LIST").result.agents
-- a renamed local in the plugin: say so instead of failing somewhere
M.sessions = function() local _ = { config, collect_sessions } end
out.changed = call("LIST")
io.stdout:write(vim.json.encode(out))
`;

test("sessions.js lists, opens, closes and deletes through the picker's own helpers", () => {
  const files = { JOB: SESSIONS.JOB, DRAW: SESSIONS.DRAW };
  for (const k of ["LIST", "WHERE", "OPEN", "NEW", "CLOSE", "DELETE"]) files[k] = WORKING + SESSIONS[k];
  const out = runLua(FAKE, files);
  assert.deepEqual(out.list, {
    result: "ok",
    cwd: process.cwd(),
    // codex is not logged in; agy deletes by its files, without its lister
    agents: [{ name: "claude_code", label: "Claude Code", deletable: true }, { name: "agy", label: "agy", deletable: true }],
    sessions: [
      { agent: "claude_code", label: "Claude Code", sessionId: "s1", title: "One", updatedAt: "2026-12-12T10:00:00Z", bufnr: 7, working: true },
      { agent: "claude_code", label: "Claude Code", sessionId: "s2", title: "", updatedAt: "", bufnr: null, working: false },
    ],
  });
  // hidden, the chat's bufnr known at once, the result once loaded, then the job is gone
  assert.deepEqual(out.open, { result: { result: "ok", why: null, bufnr: 8 }, info: { bufnr: 8 }, again: "gone" });
  assert.deepEqual(out.open_open, { result: "ok", why: null, bufnr: 7 });
  assert.deepEqual(out.open_bad, { result: "failed", why: "unsure", bufnr: 8 });
  assert.deepEqual(out.open_unknown, { result: "unknown_agent" });
  assert.deepEqual(out.new, { result: "ok", bufnr: 9 });
  assert.deepEqual(out.new_unavailable, { result: "unknown_agent" });
  assert.deepEqual(out.close, { result: "ok" });
  assert.deepEqual(out.delete, { result: "ok" });
  assert.deepEqual(out.unsupported, { result: "unsupported" });
  assert.deepEqual(out.where, { result: "ok", cwd: process.cwd(), pane: process.env.TMUX_PANE ?? "", bufnr: 7, occupied: null });
  // one chat per Neovim: when it can't make way, the plugin's reason reaches the phone
  const why = "Claude Code has an unsent prompt: send or clear it first";
  assert.deepEqual(out.new_occupied, { result: "occupied", why });
  assert.deepEqual(out.open_occupied, { result: { result: "occupied", why, bufnr: null }, info: null, again: "gone" });
  assert.deepEqual(out.where_occupied, [why, null]); // s1 is the open chat: nothing to replace
  assert.deepEqual(out.log, [
    "open claude_code s2 show=false chat=none",
    "open claude_code s1 show=false chat=7",
    "open claude_code bad show=false chat=none",
    "chat_for claude_code lister",
    "warm",
    "close 7",
    "close 7", // delete closes the open chat first
    "delete claude_code s1",
    "delete claude_code s2",
    "drawn 5",
  ]);
  assert.deepEqual(out.old, { result: "restart_nvim" });
  assert.deepEqual(out.old_list.length, 2);
  assert.deepEqual(out.changed, { result: "plugin_changed" });
});

// The installed plugin, as lazy.nvim keeps it: WHERE only answers when every helper is found, and
// delete_session is there.
const PLUGIN = path.join(os.homedir(), ".local/share/nvim/lazy/codecompanion-agents.nvim");
test("the installed codecompanion-agents.nvim still has the helpers sessions.js uses", { skip: !fs.existsSync(PLUGIN) && "plugin not installed" }, () => {
  const lua = `
local dir = arg[1]
local code = table.concat(vim.fn.readfile(dir .. "/WHERE", "b"), "\\n")
local out = load(code)(vim.NIL)
local picker = require("codecompanion_agents").sessions
for i = 1, 255 do
  local n = debug.getupvalue(picker, i)
  if n == nil then break end
  if n == "delete_session" then out.delete = true end
end
io.stdout:write(vim.json.encode(out))`;
  const out = runLua(lua, { WHERE: SESSIONS.WHERE }, ["--cmd", `set rtp+=${PLUGIN}`]);
  assert.equal(out.result, "ok");
  assert.equal(out.delete, true, "delete_session (the phone's Delete)");
});
