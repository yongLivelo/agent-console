// Session management, as <leader>as does in Neovim: list every agent's sessions for a Neovim's
// project, open one as a chat, close a chat, delete a session, start a chat. It runs
// codecompanion-agents.nvim's own session picker code, reached through the picker's closure
// (debug.getupvalue), so the phone and <leader>as behave the same and the plugin needs no API.
// shortcut: this depends on the plugin's local function names. test/sessions.test.js checks them
// against the installed plugin, and the phone says so if they change. Give the plugin a public API
// if they keep changing.
// The snippets run after server.js's FIND, which defines working(). Slow ones return { job = id }:
// server.js asks JOB for the result until it is done.

// An upvalue by name: the picker's helpers are locals of the plugin's init.lua.
const UP = `
local function up(f, name)
  for i = 1, 255 do
    local n, v = debug.getupvalue(f, i)
    if n == nil then return nil end
    if n == name then return v end
  end
end
`;

// Restored chats and chats the phone opens: a loaded session's history is drawn
// only when its chat is first shown, and a chat the phone opened is never shown in Neovim. The phone
// reads the buffer, so it draws the history the same way (render_loaded, a slice at a time).
export const DRAW = `${UP}
local function draw_loaded(c)
  local M = package.loaded["codecompanion_agents"]
  if not (c._loaded and not c._drawing and M and type(M.sessions) == "function") then return end
  local open = up(M.sessions, "open_session")
  local load_into = open and up(open, "load_into")
  local render = load_into and up(load_into, "render_loaded")
  if render then render(c) end
end
`;

const PRELUDE = `${UP}
local S = _G.__agent_console or { seq = 0 }
_G.__agent_console = S
S.jobs = S.jobs or {}
S.job_seq = S.job_seq or 0
-- The picker's helpers, or nil and why: the plugin is missing, or its code changed.
local function internals()
  local ok, M = pcall(require, "codecompanion_agents")
  if not ok or type(M) ~= "table" or type(M.sessions) ~= "function" then return nil, "no_plugin" end
  local picker = M.sessions
  local I = {
    config = up(picker, "config"),
    collect = up(picker, "collect_sessions"),
    open = up(picker, "open_session"),
    close = up(picker, "close_items"),
    -- since codecompanion-agents.nvim 313fc91; a Neovim started before that can't delete from the phone
    delete = up(picker, "delete_session"),
  }
  I.can_delete = I.delete and up(I.delete, "can_delete") or up(picker, "can_delete")
  if I.collect then
    I.by_session, I.available = up(I.collect, "chats_by_session"), up(I.collect, "agent_available")
    -- since codecompanion-agents.nvim 63e91d6: unavailable(name) says why not, or nil
    local unavailable = up(I.collect, "unavailable")
    if unavailable then I.available = function(name) return not unavailable(name) end end
  end
  if I.open then
    I.chat_for, I.listers, I.warm = up(I.open, "chat_for"), up(I.open, "listers"), up(I.open, "warm_listers")
    local load_into = up(I.open, "load_into")
    I.render = load_into and up(load_into, "render_loaded")
    I.occupied = I.chat_for and up(I.chat_for, "occupied")
  end
  for _, k in ipairs({ "config", "collect", "open", "close", "can_delete", "by_session", "available", "chat_for", "listers", "warm", "render", "occupied" }) do
    if I[k] == nil then return nil, "plugin_changed" end
  end
  return I
end
-- Start async work; start(done) may return details the caller gets at once (a chat's bufnr).
local function job(start)
  S.job_seq = S.job_seq + 1
  local id = S.job_seq
  S.jobs[id] = { done = false }
  local ok, info = pcall(start, function(result) S.jobs[id] = { done = true, result = result } end)
  if not ok then
    S.jobs[id] = { done = true, result = { result = "error", why = tostring(info) } }
    info = nil
  end
  return { job = id, info = info or vim.NIL }
end
local function agent(I, name)
  return vim.iter(I.config.agents):find(function(a) return a.name == name end)
end
`;

// A job's state; a finished one is handed out once.
export const JOB = `
local id = ...
local S = _G.__agent_console
local j = S and S.jobs and S.jobs[id]
if not j then return { done = true, result = { result = "gone" } } end
if j.done then S.jobs[id] = nil end
return j`;

// Every agent's sessions for this Neovim's :pwd, as the picker lists them (newest first, at most 5 s
// for a slow agent), and the agents a new chat can use, with whether each can be deleted: over ACP
// (its listing connection is warm by now), or agy, whose files the plugin deletes.
export const LIST = `${PRELUDE}
local I, why = internals()
if not I then return { result = why } end
return job(function(done)
  I.collect(function(items)
    local out = {}
    for _, it in ipairs(items) do
      local s, c = it.session, it.chat
      table.insert(out, {
        agent = it.agent.name, label = it.agent.label, sessionId = s.sessionId,
        title = type(s.title) == "string" and s.title or "", updatedAt = type(s.updatedAt) == "string" and s.updatedAt or "",
        bufnr = c and c.bufnr or vim.NIL, working = c and working(c) or false,
      })
    end
    local agents = {}
    for _, a in ipairs(I.config.agents) do
      if I.available(a.name) then
        local conn = I.listers[a.name]
        local deletable = a.name == "agy" or (conn ~= nil and I.can_delete(conn))
        table.insert(agents, { name = a.name, label = a.label or a.name, deletable = deletable })
      end
    end
    done({ result = "ok", cwd = vim.fn.getcwd(), agents = agents, sessions = out })
  end)
end)`;

// Where a terminal for this Neovim goes (its folder and tmux pane), the chat a session is open in, and
// why its chat can't make way for the session (as OPEN would refuse).
export const WHERE = `${PRELUDE}
local id = ...
local I, why = internals()
if not I then return { result = why } end
local c = id ~= vim.NIL and I.by_session()[id] or nil
return { result = "ok", cwd = vim.fn.getcwd(), pane = vim.env.TMUX_PANE or "", bufnr = c and c.bufnr or vim.NIL, occupied = not c and I.occupied() or vim.NIL }`;

// Open a session as a chat, hidden: the chat it is open in, else a chat that loads it, replacing that
// Neovim's chat (one chat per Neovim; a shown one's window shows the new one). Done once loaded;
// info.bufnr at once. "occupied" with why when that chat can't make way (working, loading, an
// unsent prompt).
export const OPEN = `${PRELUDE}
local name, id, title = ...
local I, why = internals()
if not I then return { result = why } end
local a = agent(I, name)
if not a then return { result = "unknown_agent" } end
return job(function(done)
  local chat, why
  chat, why = I.open(
    { agent = a, chat = I.by_session()[id], session = { sessionId = id, title = title ~= "" and title or nil } },
    { show = false },
    function(ok, reason)
      done({ result = ok and "ok" or "failed", why = reason or vim.NIL, bufnr = chat and chat.bufnr or vim.NIL })
    end
  )
  if not chat then
    done({ result = "occupied", why = why or vim.NIL, bufnr = vim.NIL })
    return nil
  end
  return { bufnr = chat.bufnr }
end)`;

// A new chat with an agent, hidden: an unused chat of that agent if there is one, else a new chat
// that takes the agent's warm connection (as the picker's open does) and replaces that Neovim's
// chat; "occupied" with why when that chat can't make way.
export const NEW = `${PRELUDE}
local name = ...
local I, why = internals()
if not I then return { result = why } end
if not agent(I, name) or not I.available(name) then return { result = "unknown_agent" } end
local chat, why = I.chat_for(name, I.listers[name])
if not chat then return { result = "occupied", why = why or vim.NIL } end
I.warm() -- replace the connection it may have taken
return { result = "ok", bufnr = chat.bufnr }`;

// Close a chat; its session stays with the agent. Closing waits up to 2 s for the agent.
export const CLOSE = `${PRELUDE}
local bufnr = ...
local I, why = internals()
if not I then return { result = why } end
return job(function(done)
  I.close({ { bufnr = bufnr } }, function() done({ result = "ok" }) end)
end)`;

// Delete a session, as the picker's <C-d>: close its chat first, then the plugin's delete_session
// (session/delete to its agent, or agy's files): "ok", "failed", "in_use", "unsupported", "no_start".
export const DELETE = `${PRELUDE}
local name, id = ...
local I, why = internals()
if not I then return { result = why } end
if not agent(I, name) then return { result = "unknown_agent" } end
if not I.delete then return { result = "restart_nvim" } end
return job(function(done)
  local c = I.by_session()[id]
  I.close(c and { { bufnr = c.bufnr } } or {}, function()
    require("codecompanion.utils.async").sync(function()
      local result = I.delete(name, id)
      vim.schedule(function() done({ result = result }) end)
    end)()
  end)
end)`;
