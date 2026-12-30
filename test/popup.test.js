// popup.js in a real Neovim (--clean, so no snacks): fake vim.ui popups that close like snacks does
// (closing calls back with nil), then the phone's view of them and its answers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { POPUP, ANSWER } from "../popup.js";

// nvim -l passes the two snippet files in _G.arg
const LUA = `
local function read(f) return table.concat(vim.fn.readfile(f, "b"), "\\n") end
local POPUP, ANSWER = read(arg[1]), read(arg[2])
local hook = function() return load(POPUP .. " return popup()")() end
local answer = function(...) return load(ANSWER)(...) end
local calls, out = {}, {}
local function fake(kind)
  return function(a, b, c)
    local cb = kind == "select" and c or b
    local h = { cb = cb }
    function h:close() vim.schedule(function() self.cb(nil) end) end -- as snacks' on_close
    calls[#calls + 1] = h
    return h
  end
end
vim.ui.select, vim.ui.input = fake("select"), fake("input")
local got = {}
local function record(...) got[#got + 1] = vim.inspect({ ... }) end
local function flush() vim.wait(20, function() return false end) end

out.none = hook() == vim.NIL
local before = #calls
vim.ui.select({ "a", { label = "view", preview = true }, "c", { label = "long", preview = { text = "long" } } }, { prompt = "Pick: ", format_item = function(i) return type(i) == "table" and i.label or i end }, record)
local p = hook()
out.opened = #calls - before -- once: two looks wrap it only once
out.choices = p.choices
out.prompt = p.prompt
out.bad = answer(p.id, 2, vim.NIL)
out.stale = answer(p.id + 1, 1, vim.NIL)
out.ok = answer(p.id, 3, vim.NIL)
flush()
out.picked, got = got, {}
out.after = hook() == vim.NIL
out.again = answer(p.id, 1, vim.NIL)

-- answered at the desk: the phone's copy goes
vim.ui.select({ "x" }, {}, record)
calls[#calls].cb("x", 1)
out.desk = hook() == vim.NIL
got = {}

-- a popup opened from another one's callback: the inner one shows, then the outer one again
vim.ui.input({ prompt = "Name: " }, record)
local outer = hook()
vim.ui.select({ "y" }, { prompt = "Inner" }, record)
out.inner = hook().prompt
answer(hook().id, vim.NIL, vim.NIL) -- cancel
flush()
out.back = hook().id == outer.id
answer(outer.id, vim.NIL, "Ünï \\"q\\"")
flush()
out.typed, got = got, {}

-- the phone's Cancel: an approval ignores a closed popup, so its own Cancel is picked; a question is closed
local function cancel(items)
  local picked
  vim.ui.select(items, {}, function(it, i) picked = { it and it.label or "closed", i } end)
  answer(hook().id, vim.NIL, vim.NIL)
  flush()
  return picked
end
out.approval = cancel({ { label = "Accept", callback = print }, { label = "Cancel", callback = print } })
out.question = cancel({ { label = "Yes" }, { label = "Cancel" } })

-- a long question in full, in codecompanion-agents' float: not on a popup that opens over it
local function float(text)
  local buf = vim.api.nvim_create_buf(false, true)
  vim.api.nvim_buf_set_lines(buf, 0, -1, false, { text })
  return vim.api.nvim_open_win(buf, false, { relative = "editor", row = 1, col = 1, width = 9, height = 1, border = "single", title = " Question " })
end
local win = float("Delete the backups?")
vim.ui.select({ "Yes" }, { prompt = "Delete…" }, record)
out.full = { hook().question }
vim.ui.input({ prompt = "Enter the URL: " }, record)
table.insert(out.full, hook().question)
answer(hook().id, vim.NIL, vim.NIL)
table.insert(out.full, hook().question)
answer(hook().id, 1, vim.NIL)
vim.api.nvim_win_close(win, true)
float("And the logs?") -- the next question's own
vim.ui.select({ "Yes" }, { prompt = "And…" }, record)
table.insert(out.full, hook().question)

-- something replaces vim.ui.select (snacks loading late): the next look wraps it again
vim.ui.select = fake("select")
hook()
vim.ui.select({ "z" }, {}, record)
out.rewrapped = hook() ~= vim.NIL
io.stdout:write(vim.json.encode(out))
`;

test("the phone sees Neovim's open popup and answers it once", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "popup-test-"));
  const file = path.join(dir, "t.lua");
  fs.writeFileSync(file, LUA);
  fs.writeFileSync(path.join(dir, "popup.lua"), POPUP);
  fs.writeFileSync(path.join(dir, "answer.lua"), ANSWER);
  try {
    const out = JSON.parse(execFileSync("nvim", ["--headless", "--clean", "-l", file, path.join(dir, "popup.lua"), path.join(dir, "answer.lua")], { encoding: "utf8", timeout: 20000 }));
    assert.equal(out.none, true);
    assert.equal(out.opened, 1);
    // the diff view is left out; a long answer (its full text in a table preview) stays
    assert.deepEqual(out.choices, [{ index: 1, label: "a" }, { index: 3, label: "c" }, { index: 4, label: "long" }]);
    assert.equal(out.prompt, "Pick:");
    assert.equal(out.bad, "bad");
    assert.equal(out.stale, "stale");
    assert.equal(out.ok, "ok");
    assert.deepEqual(out.picked, ['{ "c", 3 }']); // once: closing Neovim's copy did not cancel it
    assert.equal(out.after, true);
    assert.equal(out.again, "stale");
    assert.equal(out.desk, true);
    assert.equal(out.inner, "Inner");
    assert.equal(out.back, true);
    assert.deepEqual(out.typed, ["{}", '{ \'Ünï "q"\' }']);
    assert.deepEqual(out.approval, ["Cancel", 2]);
    assert.deepEqual(out.question, ["closed"]);
    assert.deepEqual(out.full, ["Delete the backups?", "", "Delete the backups?", "And the logs?"]);
    assert.equal(out.rewrapped, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// popup.js knows an approval's Cancel by its label: a rename there fails here instead of on the phone
const LABELS = path.join(os.homedir(), ".local/share/nvim/lazy/codecompanion.nvim/lua/codecompanion/interactions/chat/tools/labels.lua");
test("the installed CodeCompanion still calls an approval's Cancel that", { skip: !fs.existsSync(LABELS) && "plugin not installed" }, () => {
  const lua = `lua local c = dofile("${LABELS}").build_choice("cancel", print) io.stdout:write(c.label, " ", type(c.callback))`;
  assert.equal(execFileSync("nvim", ["--headless", "--clean", "--cmd", "set rtp+=" + LABELS.split("/lua/codecompanion/")[0], "--cmd", lua, "+q"], { encoding: "utf8", timeout: 20000 }), "Cancel function");
});
