// Neovim's popups (agent approvals, agent questions, a "\\" command's choices) all go through
// vim.ui.select / vim.ui.input. Wrap both (once, and again if something replaces them) so the phone
// sees the open one and can answer it; Neovim still shows it. popup() is what the phone gets.
// shortcut: popups are per Neovim, not per chat: every chat of that Neovim shows the open one.
// shortcut: a popup opened before the first poll after Neovim starts is not seen (poll is 5s).
export const POPUP = `
local S = _G.__agent_console or { seq = 0 }
_G.__agent_console = S
-- codecompanion-agents shows a long question in full in this float. It belongs to the first popup that
-- finds it: another one opened meanwhile (a "\\" command's) isn't about that question
local function question_float()
  for _, w in ipairs(vim.api.nvim_list_wins()) do
    local cfg = vim.api.nvim_win_get_config(w)
    local t = type(cfg.title) == "table" and cfg.title[1] and cfg.title[1][1] or cfg.title
    if cfg.relative ~= "" and t == " Question " and w ~= S.question_win then
      S.question_win = w
      return table.concat(vim.api.nvim_buf_get_lines(vim.api.nvim_win_get_buf(w), 0, -1, false), "\\n")
    end
  end
  return ""
end
local function track(p, call)
  S.seq = S.seq + 1
  p.id, p.question, p.prev = S.seq, question_float(), S.pending
  S.pending = p
  function p.settle() -- true once: whoever answers first (Neovim or the phone) wins
    if p.done then return false end
    p.done = true
    local top = S.pending
    while top and top.done do top = top.prev end
    S.pending = top
    return true
  end
  p.handle = call(function(...) if p.settle() then return p.cb(...) end end)
  return p.handle
end
-- The logic lives in S.on_select / S.on_input, redefined on every run; the wrappers only look it up,
-- so a restarted (newer) server takes over a running Neovim without wrapping twice.
function S.on_select(orig, items, opts, on_choice)
  local fmt = (opts or {}).format_item or tostring
  local choices = {}
  for i, it in ipairs(items) do
    -- CodeCompanion's "view the diff" choice (preview = true) only works at the desk; a table
    -- preview is codecompanion-agents' full text of a long answer, a real choice
    if not (type(it) == "table" and it.preview == true) then
      local ok, label = pcall(fmt, it) -- a throwing format_item must not stop Neovim's own popup
      table.insert(choices, { index = i, label = ok and tostring(label) or tostring(it) })
    end
  end
  local p = { kind = "select", prompt = (opts or {}).prompt or "Select", items = items, choices = choices, cb = on_choice }
  return track(p, function(cb) return orig(items, opts, cb) end)
end
function S.on_input(orig, opts, on_confirm)
  local p = { kind = "input", prompt = (opts or {}).prompt or "Input", default = (opts or {}).default or "", cb = on_confirm }
  return track(p, function(cb) return orig(opts, cb) end)
end
if vim.ui.select ~= S.select then
  local orig = vim.ui.select
  S.select = function(items, opts, on_choice) return S.on_select(orig, items, opts, on_choice) end
  vim.ui.select = S.select
end
if vim.ui.input ~= S.input then
  local orig = vim.ui.input
  S.input = function(opts, on_confirm) return S.on_input(orig, opts, on_confirm) end
  vim.ui.input = S.input
end
local function popup()
  local p = S.pending
  if not p then return vim.NIL end
  return { id = p.id, kind = p.kind, prompt = vim.trim(p.prompt), question = p.question, choices = p.choices, default = p.default }
end
`;

// Answer the open popup from the phone: close Neovim's copy, then run its callback as a pick would.
export const ANSWER = `${POPUP}
local id, index, text = ...
if index == vim.NIL then index = nil end -- JSON null arrives as vim.NIL
if text == vim.NIL then text = nil end
local p = S.pending
if not p or p.id ~= id then return "stale" end
if p.kind == "select" and index and not vim.iter(p.choices):any(function(c) return c.index == index end) then return "bad" end
if p.kind == "select" and not index then
  -- An approval (its choices carry callbacks) ignores a closed popup, since its keys still answer it at
  -- the desk: the phone's Cancel is its own Cancel choice, or the agent would wait forever
  for i, it in ipairs(p.items) do
    if type(it) == "table" and it.callback and it.label == "Cancel" then index = i end
  end
end
if not p.settle() then return "stale" end
pcall(function() p.handle:close() end) -- its own cancel callback is ignored: settled above
vim.schedule(function()
  if p.kind == "select" then p.cb(index and p.items[index] or nil, index)
  else p.cb(text) end
end)
return "ok"`;
