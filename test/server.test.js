// The real server.js on a free port, with its own home, state and runtime folders, stand-ins for tmux,
// workmux and ps first on its PATH, and fake Neovims that answer every call with their chat list (one test runs a real one).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { gunzipSync } from "node:zlib";

const ROOT = path.join(import.meta.dirname, "..");
const skip = !fs.existsSync(path.join(ROOT, "node_modules")) && "run npm install first";
const PID = 4194999; // over Linux's highest pid: no real process has it
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ac-"));
const file = (name) => path.join(dir, name);
const servers = [];
let child, port, cli, outside;
let output = ""; // what the server printed

const api = async (p, body) => {
  const res = await fetch(`http://127.0.0.1:${port}/api/${p}`, body && { method: "POST", body: JSON.stringify(body) });
  return res.json();
};
const listen = (server, where) => new Promise((r) => server.listen(where, r));

async function fakeNvim(pid, chats, more) {
  const { encode } = await import("@msgpack/msgpack");
  const server = net.createServer((s) => (s.on("error", () => {}), s.once("data", () => s.write(encode([1, 1, null, { pane: "", chats, ...more }])))));
  servers.push(server);
  await listen(server, file(`run/nvim.${pid}.0`));
}

// a real Neovim on the test's runtime folder; init: Lua it starts with. Kill it when done.
async function realNvim(init = "", cwd = dir) {
  const nvim = spawn("nvim", ["--headless", "--clean", "--cmd", `lua ${init}`], { cwd, env: { ...process.env, XDG_RUNTIME_DIR: file("run"), XDG_STATE_HOME: file("state") }, stdio: "ignore" });
  while (!fs.existsSync(file(`run/nvim.${nvim.pid}.0`))) await new Promise((r) => setTimeout(r, 50));
  return nvim;
}

// Google's side of the mic: the token request, then the phone's WebSocket. It keeps what it was sent.
const KEY = "a-test-key";
const google = { status: 200, asked: [], sockets: [], audio: 0, ended: 0, delay: 0 };
async function startGoogle() {
  const { WebSocketServer } = await import("ws");
  google.server = http.createServer(async (req, res) => {
    google.asked.push({ url: req.url, key: req.headers["x-goog-api-key"], body: JSON.parse(Buffer.concat(await req.toArray())) });
    res.writeHead(google.status);
    res.end(JSON.stringify(google.status === 200 ? { name: "auth_tokens/one" } : { error: { message: `bad key ${KEY}` } }));
  });
  servers.push(google.server);
  await new Promise((r) => google.server.listen(0, "127.0.0.1", r));
  new WebSocketServer({ server: google.server }).on("connection", (ws) => {
    google.sockets.push(ws);
    ws.on("message", (raw) => {
      const m = JSON.parse(raw);
      if (m.setup) setTimeout(() => ws.send(Buffer.from('{"setupComplete":{}}')), google.delay); // Google sends its JSON as binary
      if (m.realtimeInput?.audio) (google.audio += 1), (google.last = m.realtimeInput.audio);
      if (m.realtimeInput?.audioStreamEnd) google.ended += 1;
    });
  });
}

before(async () => {
  if (skip) return;
  for (const d of ["bin", "home", "run", "state/agent-console"]) fs.mkdirSync(file(d), { recursive: true });
  const stub = (name, body) => fs.writeFileSync(file(`bin/${name}`), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  cli = spawn("sleep", ["60"]); // stands for a CLI, in tmux with session s2
  outside = spawn("sleep", ["60"]); // a CLI outside tmux, with session s4
  fs.mkdirSync(file("home/.claude/sessions"), { recursive: true });
  fs.writeFileSync(file(`home/.claude/sessions/${outside.pid}.json`), JSON.stringify({ sessionId: "s4" }));
  stub("ps", `[ -e "${file("ps-down")}" ] && exit 1\nprintf '10 1 tmux: server\\n${PID} 10 claude\\n${cli.pid} 10 claude\\n${outside.pid} 1 claude\\n'`);
  stub("workmux", `[ -e "${file("workmux-down")}" ] && exit 1\necho '{"agents":[{"pane_id":"%7","agent_kind":"claude","status":"waiting","workdir":"/p"}]}'`);
  stub("tmux", `echo "$*" >> "${file("tmux.log")}"
case "$1" in
  list-panes) [ -e "${file("tmux-down")}" ] && { cat "${file("tmux-down")}" >&2; exit 1; }
    printf '%%7\\t${PID}\\t/p\\t\\t\\ttopic\\n%%8\\t${cli.pid}\\t/p\\ts2\\t\\ttopic\\n' ;;
  attach-session) yes $(printf %01000d 0) | head -c 30000000; touch "${file("all-read")}" ;;
  list-windows) sleep 0.5; printf 'main\\t1\\tsh\\t1\\n' ;;
  load-buffer) cat > /dev/null ;;
esac`);
  // nothing listens there: an alert sent by mistake stays on this machine
  fs.writeFileSync(file("state/agent-console/subscriptions.json"), JSON.stringify([{ endpoint: "https://127.0.0.1:1/known", keys: {} }]));
  await fakeNvim(11, [], { result: "ok" });
  await fakeNvim(12, [], { result: "ok", occupied: "Claude Code is still working" });
  await fakeNvim(22, [{ bufnr: 5, sessionId: "s1", working: false }]);
  const probe = net.createServer();
  await listen(probe, 0);
  port = probe.address().port;
  await new Promise((r) => probe.close(r));
  await startGoogle();
  const env = { ...process.env, GEMINI_URL: `http://127.0.0.1:${google.server.address().port}`, PORT: port, HOME: file("home"), XDG_STATE_HOME: file("state"), XDG_RUNTIME_DIR: file("run"), PATH: `${file("bin")}:${process.env.PATH}` };
  child = spawn(process.execPath, ["server.js"], { cwd: ROOT, env, stdio: ["ignore", "pipe", "inherit"] });
  child.stdout.on("data", (d) => (output += d));
  await once(child.stdout, "data"); // it listens
});

after(async () => {
  if (child && child.exitCode === null) {
    child.kill();
    await once(child, "exit");
  }
  cli?.kill();
  outside?.kill();
  for (const s of servers) s.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("a session open in another Neovim is neither opened nor deleted", { skip }, async () => {
  const session = { agent: "claude_code", sessionId: "s1" };
  for (const [path, body] of [["open", session], ["delete", session], ["open", { ...session, where: "terminal", close: true }]])
    assert.deepEqual(await api(`nvim/11/${path}`, body), { result: "other_nvim", chat: "22-5" });
  assert.notEqual((await api("nvim/22/delete", session)).result, "other_nvim"); // its own Neovim may
});

test("a session is neither opened nor deleted when a Neovim, tmux or ps gives no answer", { skip }, async () => {
  const session = { agent: "claude_code", sessionId: "s3" };
  const results = () => Promise.all(["open", "delete"].map(async (action) => (await api(`nvim/11/${action}`, session)).result));
  const unchecked = ["unchecked", "unchecked"];
  const silent = net.createServer(() => {});
  servers.push(silent); // closed below too, unless a check fails first
  await listen(silent, file("run/nvim.44.0"));
  assert.deepEqual(await results(), unchecked);
  // already open in a terminal: shown, nothing to check
  assert.deepEqual(await api("nvim/11/open", { agent: "claude_code", sessionId: "s2", where: "terminal" }), { result: "ok", pane: "p8" });
  silent.close(); // removes its socket
  for (const [down, error, expected] of [
    ["ps-down", "", unchecked],
    ["tmux-down", "server exited unexpectedly", unchecked],
    ["tmux-down", "no server running on /tmp/tmux-1000/default", ["ok", "ok"]], // passed on to the (fake) Neovim
    ["tmux-down", "error connecting to /tmp/tmux-1000/default (No such file or directory)", ["ok", "ok"]],
  ]) {
    fs.writeFileSync(file(down), error);
    assert.deepEqual(await results(), expected, `${down} ${error}`);
    fs.rmSync(file(down));
  }
});

test("a session open in a CLI is opened or deleted only once the CLI is closed", { skip }, async () => {
  const session = { agent: "claude_code", sessionId: "s2" };
  for (const action of ["open", "delete"]) assert.deepEqual(await api(`nvim/11/${action}`, session), { result: "in_terminal", pane: "p8" });
  // its Neovim's chat can't make way: the CLI isn't closed for nothing
  assert.deepEqual(await api("nvim/12/open", { ...session, close: true }), { result: "occupied", why: "Claude Code is still working" });
  // nor for a Neovim that doesn't answer, or one that isn't in tmux when a terminal is asked for
  const silent = net.createServer(() => {});
  servers.push(silent);
  await listen(silent, file("run/nvim.45.0"));
  assert.deepEqual(await api("nvim/45/delete", { ...session, close: true }), { error: "Neovim did not answer" });
  silent.close();
  assert.equal(cli.signalCode, null);
  assert.deepEqual(await api("nvim/11/open", { ...session, sessionId: "s4", where: "terminal", close: true }), { result: "no_tmux" });
  assert.equal(outside.signalCode, null);
  await api("nvim/11/delete", { ...session, close: true });
  assert.equal(cli.signalCode, "SIGTERM");
});

test("a message to a CLI that waits for an answer is pasted only when sent anyway", { skip }, async () => {
  const pasted = () => /paste-buffer|send-keys/.test(fs.readFileSync(file("tmux.log"), "utf8"));
  assert.deepEqual(await api("pane/p7/send", { text: "no, don't" }), { result: "waiting" });
  assert.equal(pasted(), false);
  assert.deepEqual(await api("pane/p7/send", { text: "no, don't", anyway: true }), { result: "ok" });
  assert.equal(pasted(), true);
});

test("a pane leaves tmux's scroll mode before a message or a key", { skip }, async () => {
  fs.writeFileSync(file("tmux.log"), "");
  await api("pane/p7/send", { text: "hi", anyway: true });
  await api("pane/p7/keys", { key: "Esc" });
  const calls = fs.readFileSync(file("tmux.log"), "utf8").match(/copy-mode -q -t %7|paste-buffer|send-keys/g);
  assert.deepEqual(calls, ["copy-mode -q -t %7", "paste-buffer", "send-keys", "copy-mode -q -t %7", "send-keys"]);
});

test("a failed workmux call keeps the last statuses", { skip }, async () => {
  assert.equal((await api("pane/p7")).status, "waiting");
  fs.writeFileSync(file("workmux-down"), "");
  assert.equal((await api("pane/p7")).status, "waiting");
});

test("a chat whose Neovim quit is closed, not unreachable", { skip }, async () => {
  assert.deepEqual(await api("chat/33-1"), { error: "Neovim closed" });
});

test("the phone can ask whether its push subscription is still known", { skip }, async () => {
  assert.deepEqual(await api("push/known", { endpoint: "https://127.0.0.1:1/known" }), { known: true });
  assert.deepEqual(await api("push/known", { endpoint: "https://127.0.0.1:1/lost" }), { known: false });
});

test("another site can't show the app in a frame", { skip }, async () => {
  assert.equal((await fetch(`http://127.0.0.1:${port}/`)).headers.get("x-frame-options"), "DENY");
});

test("a connection reset while a terminal opens doesn't stop the server", { skip }, async () => {
  const s = net.connect(port, "127.0.0.1");
  s.write(`GET /term?session=main HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`);
  await new Promise((r) => setTimeout(r, 200)); // tmux takes 0.5 s to list its sessions
  s.resetAndDestroy();
  await new Promise((r) => setTimeout(r, 600));
  assert.equal(child.exitCode, null);
  assert.deepEqual(await api("push/known", { endpoint: "" }), { known: false });
});

test("tmux isn't read faster than the phone takes it", { skip }, async () => {
  const { WebSocket } = await import("ws");
  const ws = new WebSocket(`ws://127.0.0.1:${port}/term?session=main`);
  await once(ws, "open");
  ws.pause();
  await new Promise((r) => setTimeout(r, 3000));
  assert.equal(fs.existsSync(file("all-read")), false); // 30 MB don't fit in the 1 MB kept and the sockets
  ws.resume();
  let got = 0;
  ws.on("message", (d) => (got += d.length));
  await once(ws, "close");
  assert.ok(got >= 30000000, `${got}`);
});

test("a command Neovim was too stuck to take in time never runs late", { skip }, async () => {
  const nvim = await realNvim();
  try {
    nvim.kill("SIGSTOP");
    assert.deepEqual(await api(`nvim/${nvim.pid}/quit`, {}), { result: "error" });
    nvim.kill("SIGCONT");
    await new Promise((r) => setTimeout(r, 1000));
    assert.equal(nvim.exitCode, null); // it didn't quit after the phone was told it failed
    assert.deepEqual(await api(`nvim/${nvim.pid}/quit`, {}), { result: "ok" });
  } finally {
    nvim.kill("SIGKILL");
  }
});

// CodeCompanion's open chats, as far as the server's Lua reads them; text: unsent, in the prompt (false: no prompt split)
const CHATS = (chats) => `
  local function chat(c, text)
    c.bufnr = vim.api.nvim_create_buf(false, true)
    c.ui = { input = text ~= false and { bufnr = c.bufnr, get_prompt = function() return text or "" end } or nil }
    return { chat = c }
  end
  local chats = { ${chats} }
  package.loaded["codecompanion"] = {}
  package.loaded["codecompanion.interactions.chat"] = { buf_get_chat = function() return chats end }`;

test("only a chat with nothing to lose is empty (the phone deletes it without asking)", { skip }, async () => {
  const nvim = await realNvim(CHATS(`
    chat({ title = "new", messages = { { role = "system", content = "x" }, { role = "user", content = "" } } }),
    chat({ title = "new, no split" }, false),
    chat({ title = "sent", messages = { { role = "user", content = "hi" } } }),
    chat({ title = "loading", _loading = true, acp_connection = { session_id = "real" } }),
    chat({ title = "loaded", acp_connection = { session_id = "real", _loaded_session = true } }),
    chat({ title = "unsent text" }, "a draft"),
    chat({ title = "restoring", _loading = true, _restore_entry = { draft = "a draft" } }),
    chat({ title = "restored", _loaded = { draft = "a draft" }, acp_connection = { session_id = "real", _loaded_session = true } }),
    chat({ title = "drawing", _drawing = { draft = "a draft" }, acp_connection = { session_id = "real", _loaded_session = true } }),
    chat({ title = "restored, no draft", _loaded = {}, acp_connection = { session_id = "real", _loaded_session = true } }),
    chat({ title = "queued", _btw = "next", messages = { { role = "user", content = "hi" } } })`));
  try {
    const chats = (await api("agents")).filter((a) => a.pid === String(nvim.pid));
    assert.deepEqual(Object.fromEntries(chats.map((c) => [c.title, c.empty])), { new: true, "new, no split": true, sent: false, loading: false, loaded: false, "unsent text": false, restoring: false, restored: false, drawing: false, "restored, no draft": false, queued: false });
    // closing one that holds unsent or queued text asks first, also a restored one whose draft isn't in its prompt yet
    assert.deepEqual(chats.filter((c) => c.unsent).map((c) => c.title).sort(), ["drawing", "queued", "restored", "restoring", "unsent text"]);
  } finally {
    nvim.kill("SIGKILL");
  }
});

test("a command's popup is a card on the phone, and only a picker is finished in Neovim", { skip }, async () => {
  // as with snacks, an input and a picker each open a float and go into it
  const nvim = await realNvim(`${CHATS("chat({})")}
  local function float() vim.api.nvim_open_win(vim.api.nvim_create_buf(false, true), true, { relative = "editor", row = 1, col = 1, width = 9, height = 1 }) end
  vim.ui.input = float
  local run = { quiet = function() end, ask = function() vim.ui.input({ prompt = "URL" }, print) end, pick = float }
  package.loaded["codecompanion.providers.completion"] = { slash_commands = function() return vim.tbl_map(function(n) return { label = "\\\\" .. n } end, vim.tbl_keys(run)) end }
  package.loaded["codecompanion.interactions.chat.slash_commands"] = { run = function(item) run[item.label:sub(2)]() end }`);
  try {
    const { id } = (await api("agents")).find((a) => a.pid === String(nvim.pid));
    const slash = (name) => api(`chat/${id}/slash`, { name });
    assert.deepEqual(await slash("quiet"), { result: "ok", text: "", waiting: false });
    assert.deepEqual(await slash("ask"), { result: "ok", text: "", waiting: false, card: true });
    assert.deepEqual(await slash("pick"), { result: "ok", text: "", waiting: true }); // the open card is not this command's
  } finally {
    nvim.kill("SIGKILL");
  }
});

// A message sent to CHAT, then a "\\" command that adds text to the prompt, with a draft waiting there
async function sendsAndKeepsDraft(init, sent) {
  const nvim = await realNvim(init);
  try {
    const draft = () => execFileSync("nvim", ["--server", file(`run/nvim.${nvim.pid}.0`), "--remote-expr", "luaeval('CHAT.ui.input:get_prompt()')"], { encoding: "utf8", timeout: 5000 }).trim();
    const { id } = (await api("agents")).find((a) => a.pid === String(nvim.pid));
    assert.equal(draft(), "a draft");
    assert.deepEqual(await api(`chat/${id}/send`, { text: "two\nlines" }), { result: sent });
    assert.equal(draft(), "a draft");
    const { text, ...rest } = await api(`chat/${id}/slash`, { name: "now" });
    assert.deepEqual(rest, { result: "ok", waiting: false });
    assert.match(text, /\d\d:\d\d/);
    assert.equal(draft(), "a draft");
    return await api(`chat/${id}`);
  } finally {
    nvim.kill("SIGKILL");
  }
}

test("a message and a command's text go out, and the draft in Neovim's prompt stays", { skip }, async () => {
  const chat = await sendsAndKeepsDraft(`${CHATS("")}
  CHAT = chat({ title = "t", adapter = { name = "x", formatted_name = "X" } }).chat
  chats[1] = { chat = CHAT }
  local prompt = "a draft"
  CHAT.ui.roles = { user = "Me", llm = function(a) return a.formatted_name end }
  CHAT.ui.adapter = CHAT.adapter
  CHAT.ui.format_header = function(_, role) return "## " .. role end
  CHAT.ui.input.get_prompt = function() return prompt end
  CHAT.ui.input.clear_prompt = function() prompt = "" end
  CHAT.ui.input.add_prompt = function(_, text) prompt = prompt == "" and text or prompt .. "\\n" .. text end
  vim.api.nvim_buf_set_lines(CHAT.bufnr, 0, -1, false, { "## Me", "", "hi", "", "## X", "", "hello" })
  function CHAT:submit()
    vim.api.nvim_buf_set_lines(self.bufnr, -1, -1, false, vim.split("## Me\\n\\n" .. prompt, "\\n"))
    prompt = ""
  end
  package.loaded["codecompanion.providers.completion"] = { slash_commands = function() return { { label = "\\\\now" } } end }
  package.loaded["codecompanion.interactions.chat.slash_commands"] = { run = function(_, c) c.ui.input:add_prompt("12:30") end }`, "ok");
  assert.deepEqual(chat.messages, [{ role: "user", text: "hi" }, { role: "llm", text: "hello" }, { role: "user", text: "two\nlines" }]);
});

// The same through the installed CodeCompanion's own prompt, queue and commands, with an agent at work
// (so nothing is sent): a rename there fails here instead of on the phone.
const LAZY = path.join(os.homedir(), ".local/share/nvim/lazy");
const noPlugin = !fs.existsSync(path.join(LAZY, "codecompanion.nvim")) && "plugin not installed";
test("the installed CodeCompanion still has what sending and reading a chat use", { skip: skip || noPlugin }, async () => {
  const chat = await sendsAndKeepsDraft(`
  vim.opt.rtp:append({ "${LAZY}/codecompanion.nvim", "${LAZY}/plenary.nvim" })
  require("codecompanion")
  local Chat = require("codecompanion.interactions.chat")
  local adapter = { name = "x", formatted_name = "X", type = "acp" }
  local bufnr = vim.api.nvim_create_buf(false, true)
  local input = require("codecompanion.interactions.chat.ui.input").new({ chat_bufnr = bufnr, on_closed = function() end })
  local ui = setmetatable({ adapter = adapter, roles = { user = "Me", llm = "X" }, input = input }, { __index = require("codecompanion.interactions.chat.ui") })
  CHAT = setmetatable({ bufnr = bufnr, adapter = adapter, ui = ui, _turn_in_progress = true }, { __index = Chat })
  CHAT.prompt = require("codecompanion.interactions.chat.prompt.split").new({ chat = CHAT })
  Chat.buf_get_chat = function() return { { chat = CHAT } } end
  input:add_prompt("a draft")
  vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, { "## Me", "", "hi", "", "## X", "", "hello" })`, "queued");
  assert.deepEqual(chat.messages, [{ role: "user", text: "hi" }, { role: "llm", text: "hello" }]);
  assert.deepEqual([chat.queued].flat(), ["two\nlines"]);
});

// The phone's page in a headless Chrome; returns js(code), which runs code in the page and gives its result
const CHROME = "/usr/bin/google-chrome-stable";
async function openPage(hash, flags = []) {
  const chrome = spawn(CHROME, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${file("chrome")}`, "--no-first-run", ...flags, `http://127.0.0.1:${port}/#${hash}`], { env: { ...process.env, HOME: file("home") }, stdio: ["ignore", "ignore", "pipe"] });
  let log = "";
  chrome.stderr.on("data", (d) => (log += d));
  while (!/ws:.*\n/.test(log)) await once(chrome.stderr, "data", { signal: AbortSignal.timeout(15000) }); // a Chrome that can't start: fail, not hang
  const targets = await (await fetch(`http://${log.match(/ws:\/\/([^/]+)/)[1]}/json`)).json();
  const ws = new WebSocket(targets.find((t) => t.type === "page").webSocketDebuggerUrl);
  await once(ws, "open");
  let calls = 0;
  const js = async (expression) => {
    const id = ++calls;
    ws.send(JSON.stringify({ id, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true, userGesture: true } }));
    for (;;) {
      const [e] = await once(ws, "message");
      const m = JSON.parse(e.data);
      if (m.id !== id) continue;
      if (m.error) return js(expression); // the page is still loading
      if (m.result.exceptionDetails) assert.fail(m.result.exceptionDetails.exception.description);
      return m.result.result.value;
    }
  };
  return { chrome, js };
}

test("a chat keeps what is selected and scrolled while the agent writes on, and an empty one says so", { skip: skip || (!fs.existsSync(CHROME) && "no Chrome") }, async () => {
  const nvim = await realNvim(`${CHATS(`chat({ title = "empty" }), chat({ title = "writing" }), chat({ title = "long" })`)}
  for _, e in ipairs(chats) do
    e.chat.adapter = { name = "x", formatted_name = "X" }
    e.chat.ui.roles = { user = "Me", llm = "X" }
    e.chat.ui.format_header = function(_, role) return "## " .. role end
  end
  local function write(i, lines) vim.api.nvim_buf_set_lines(chats[i].chat.bufnr, -1, -1, false, lines) end
  local turns = 0
  local function turn()
    turns = turns + 1
    write(3, { "## Me", "", "continue", "", "## X", "", "answer " .. turns, "" })
  end
  for _ = 1, 25 do turn() end
  write(2, { "## Me", "", "select me", "", "## X", "", "\`\`\`", ("wide "):rep(200), "\`\`\`", "" })
  vim.uv.new_timer():start(0, 300, vim.schedule_wrap(function() write(2, { "one more", "" }) turn() end))`);
  let page;
  try {
    const chats = (await api("agents")).filter((a) => a.pid === String(nvim.pid));
    const chat = (title) => `chat/${chats.find((c) => c.title === title).id}`;
    page = await openPage(chat("writing"));
    // waits in the page until what is true, 10 s at most
    const until = (what) => page.js(`(async () => { for (let i = 0; i < 100 && !(${what}); i++) await new Promise((r) => setTimeout(r, 100)); return !!(${what}); })()`);
    assert.ok(await until(`document.querySelector(".msg.llm p")`));
    await page.js(`code = document.querySelector(".msg pre"); code.scrollLeft = 200; getSelection().selectAllChildren(document.querySelector(".msg.user")); blocks = document.querySelectorAll(".msg.llm p").length`);
    assert.ok(await until(`document.querySelectorAll(".msg.llm p").length > blocks + 5`)); // two polls or more
    assert.deepEqual(await page.js(`[document.querySelector(".msg pre").scrollLeft, String(getSelection())]`), [200, "select me"]);
    // only the last 40 messages are sent: the older ones leave at the top, the same question comes again
    await page.js(`location.hash = "${chat("long")}"`);
    assert.ok(await until(`document.querySelectorAll(".msg").length === 40`));
    await page.js(`answers = () => [...document.querySelectorAll(".msg.llm p")]; oldest = answers()[0].textContent; newest = answers().at(-1); getSelection().selectAllChildren(newest)`);
    assert.ok(await until(`answers()[0].textContent !== oldest`));
    assert.ok(await page.js(`newest.isConnected && String(getSelection()) === newest.textContent`));
    await page.js(`location.hash = "${chat("empty")}"`);
    assert.ok(await until(`document.getElementById("msgs").textContent === "No messages yet."`));
  } finally {
    nvim.kill("SIGKILL");
    if (page?.chrome.kill()) await once(page.chrome, "exit"); // or it still writes its profile in dir
  }
});

test("answers are compressed for a phone that takes gzip", { skip }, async () => {
  const get = (headers) =>
    new Promise((r) => http.get({ port, path: "/api/push/key", headers }, async (res) => r([res.headers["content-encoding"], Buffer.concat(await res.toArray())])));
  const [, plain] = await get({});
  const [encoding, body] = await get({ "Accept-Encoding": "gzip, deflate, br" });
  assert.equal(encoding, "gzip");
  assert.deepEqual(gunzipSync(body), plain);
  assert.ok(JSON.parse(plain).key);
});

test("@ finds files by path, whatever their case, and lists the folder's top level first", { skip }, async () => {
  const deep = "Projects/app/src/deep/";
  fs.mkdirSync(file(`proj/${deep}`), { recursive: true });
  fs.mkdirSync(file("proj/.cache"));
  fs.mkdirSync(file("proj/many"));
  for (const f of [`${deep}server.js`, ".cache/server.js", "$(touch pwned)"]) fs.writeFileSync(file(`proj/${f}`), "");
  for (let i = 0; i < 40; i++) fs.writeFileSync(file(`proj/many/${i}`), "");
  const nvim = await realNvim(CHATS("chat({})"), file("proj"));
  try {
    const { id } = (await api("agents")).find((a) => a.pid === String(nvim.pid));
    const files = (q) => api(`chat/${id}/files?q=${encodeURIComponent(q)}`);
    assert.deepEqual(await files("Server.js"), [`${deep}server.js`]);
    assert.deepEqual(await files("projects/srv"), [`${deep}server.js`]);
    assert.deepEqual((await files("")).slice(0, 3).sort(), ["$(touch pwned)", "Projects/", "many/"]);
    assert.equal((await files("")).length, 30);
    assert.deepEqual(await files("$(touch pwned)"), ["$(touch pwned)"]); // text, not a command
    assert.equal(fs.existsSync(file("proj/pwned")), false);
    assert.deepEqual(await files("zzz"), []);
  } finally {
    nvim.kill("SIGKILL");
  }
});

const keyFile = file("home/.config/gemini-api-key");
const saveKey = (key) => (fs.mkdirSync(path.dirname(keyFile), { recursive: true }), fs.writeFileSync(keyFile, key, { mode: 0o600 }));

test("the mic's token: made only for a POST from the app, for one use of one model, and the key stays on the PC", { skip }, async () => {
  const ask = async (opts) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/mic`, { method: "POST", body: '{"folder":"my-app"}', ...opts });
    const text = await res.text();
    assert.ok(!text.includes(KEY), text);
    return [res.status, JSON.parse(text)];
  };
  fs.rmSync(keyFile, { force: true });
  assert.match((await ask())[1].error, /No Gemini key/);
  saveKey(`${KEY}\n`);
  assert.equal((await ask({ headers: { Origin: "https://evil.example" } }))[0], 403);
  assert.equal((await ask({ method: "GET", body: undefined }))[0], 404);
  assert.equal(google.asked.length, 0);
  for (const [status, error] of [[400, /refused the key/], [403, /refused the key/], [429, /limit/], [500, /didn't answer/]]) {
    google.status = status;
    const [code, body] = await ask();
    assert.equal(code, 502);
    assert.match(body.error, error);
  }
  google.status = 200;
  saveKey("two\nlines"); // Node's error for a header like that quotes it
  const bad = await ask();
  assert.match(bad[1].error, /refused the key/);
  assert.doesNotMatch(JSON.stringify(bad), /two|lines/);
  saveKey(KEY);
  const [, answer] = await ask();
  assert.match(answer.url, /^ws:.*BidiGenerateContentConstrained\?access_token=auth_tokens%2Fone$/);
  const { url, key, body } = google.asked.at(-1);
  assert.deepEqual([url, key, body.uses, body.bidiGenerateContentSetup.model], ["/v1beta/auth_tokens", KEY, 1, "models/gemini-transcribe-live-1"]);
  assert.ok(Date.parse(body.newSessionExpireTime) - Date.now() <= 60000 && Date.parse(body.expireTime) - Date.now() <= 11 * 60000);
  const terms = body.bidiGenerateContentSetup.inputAudioTranscription.customVocabulary;
  assert.ok(terms.includes("CodeCompanion") && terms.includes("my-app"));
  assert.ok(!output.includes(KEY));
});

test("the mic writes what is said at the cursor, keeps what is typed, and is off after a stop, a send, a leave, a lock or a lost connection", { skip: skip || (!fs.existsSync(CHROME) && "no Chrome") }, async () => {
  saveKey(KEY);
  const nvim = await realNvim(`${CHATS(`chat({ title = "mic" })`)}
  local c = chats[1].chat
  c.adapter = { name = "x", formatted_name = "X" }
  c.ui.roles = { user = "Me", llm = "X" }
  c.ui.format_header = function(_, role) return "## " .. role end
  c.ui.input.clear_prompt = function() end
  c.ui.input.add_prompt = function() end
  c.submit = function() end`);
  let page;
  try {
    const { id } = (await api("agents")).find((a) => a.pid === String(nvim.pid));
    page = await openPage(`chat/${id}`, ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"]);
    const { js } = page;
    const until = (what) => js(`(async () => { for (let i = 0; i < 100 && !(${what}); i++) await new Promise((r) => setTimeout(r, 50)); return !!(${what}); })()`);
    const has = async (value) => assert.ok(await until(`box.value === ${JSON.stringify(value)}`), `${await js("box.value")} / ${value}`);
    const hear = (...said) => said.forEach((s) => google.sockets.at(-1).send(Buffer.from(JSON.stringify({ serverContent: s }))));
    const interim = (text) => ({ interimInputTranscription: { text } });
    const final = (text) => ({ inputTranscription: { text } });
    const toast = (text) => until(`[...document.querySelectorAll(".toast")].some((t) => t.textContent.includes(${JSON.stringify(text)}))`);
    const type = (text, from, to = from) => js(`box.setRangeText(${JSON.stringify(text)}, ${from}, ${to}, "end"); box.dispatchEvent(new Event("input"))`);
    const fill = (text, at = text.length) => js(`box.value = ${JSON.stringify(text)}; box.setSelectionRange(${at}, ${at}); box.dispatchEvent(new Event("input"))`);
    const off = async (why) => assert.ok(await until(`button.getAttribute("aria-pressed") === "false" && !state.textContent && track.readyState === "ended"`), why);
    const on = async () => {
      const before = google.sockets.length;
      await js(`button.click()`);
      assert.ok(await until(`state.textContent === "Listening"`), await js(`document.getElementById("toasts").textContent`));
      assert.equal(google.sockets.length, before + 1);
      assert.deepEqual(await js(`[button.getAttribute("aria-pressed"), track.readyState]`), ["true", "live"]);
    };
    assert.ok(await until(`document.getElementById("mic") && document.getElementById("agent").textContent`));
    await js(`globalThis.find = () => { box = document.getElementById("prompt"); button = document.getElementById("mic"); state = document.getElementById("mic-state"); }; find();
      ask = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = async (c) => { const s = await ask(c); track = s.getTracks()[0]; return s; }; 0`);

    // at the cursor, in the middle of a text: a changing text replaces itself, the final ones join up
    await fill("fix bug", 4);
    google.delay = 3500; // a slow phone network: what is said meanwhile goes out at once, all of it
    await on();
    google.delay = 0;
    assert.ok(await until(`state.textContent === "Listening"`));
    for (let i = 0; i < 40 && google.audio < 30; i++) await new Promise((r) => setTimeout(r, 50));
    assert.ok(google.audio >= 30, `${google.audio} pieces`);
    hear(interim("the"), interim(" the knew"), final("the new"));
    await has("fix the new bug");
    hear(interim(" ugly"), final(", ugly"), interim(" and"), final("and old"));
    await has("fix the new, ugly and old bug");
    for (let i = 0; i < 100 && !google.last; i++) await new Promise((r) => setTimeout(r, 50));
    const audio = google.audio;
    assert.equal(google.last.mimeType, "audio/pcm;rate=16000");
    assert.equal(Buffer.from(google.last.data, "base64").length, 3200); // 100 ms

    // typed before, after and inside a text that still changes
    await fill("");
    hear(interim("open the"));
    await has("open the");
    await type("Please ", 0);
    await type(" thanks", 15);
    hear(interim("open the red"), interim("open the red door"));
    await has("Please open the red door thanks");
    await type("green", 16, 19);
    hear(interim("open the red door now"), final("Open the red door now."));
    await has("Please open the green door now. thanks");
    assert.ok(google.audio > audio);

    // stop: the mic is off at once, the last words still come
    await fill("");
    hear(interim("last"));
    await has("last");
    const ended = google.ended;
    await js(`button.click()`);
    await off("stop");
    for (let i = 0; i < 40 && google.ended === ended; i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal(google.ended, ended + 1);
    hear(final("last words"));
    await has("last words");

    // sent: what comes after it isn't put back in the box
    await on();
    hear(interim("and more"));
    await has("last words and more");
    await js(`document.getElementById("send").click()`);
    await off("send");
    hear(final("and more."));
    await has("");
    await on();
    await fill("typed");
    hear(interim("and said")); // held back while you type: sent with it, not left in the box
    await new Promise((r) => setTimeout(r, 200));
    await js(`document.getElementById("send").click()`);
    await off("send while typing");
    await has("");

    // the connection drops, the session ends: the text stays, and it says why
    await on();
    hear(interim("kept"));
    await has("kept");
    google.sockets.at(-1).terminate();
    await off("connection lost");
    assert.ok(await toast("connection to Google was lost"));
    await has("kept");
    await on();
    google.sockets.at(-1).close(1011, "You exceeded your current quota");
    await off("limit");
    assert.ok(await toast("limit"));
    await on();
    hear(interim("so far"));
    await has("kept so far");
    google.sockets.at(-1).send(Buffer.from('{"goAway":{"timeLeft":"10s"}}'));
    await off("10 minutes");
    assert.ok(await toast("10 minutes"));
    await has("kept so far");

    // the phone is locked
    await on();
    await js(`Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true }); document.dispatchEvent(new Event("visibilitychange")); delete document.visibilityState`);
    await off("lock");

    // the chat is left: the words are in its draft
    await on();
    hear(interim("then left"));
    await has("kept so far then left");
    await js(`location.hash = "agents"`);
    assert.ok(await until(`track.readyState === "ended"`));
    await js(`location.hash = "chat/${id}"`);
    assert.ok(await until(`document.getElementById("mic")`));
    await js(`find()`);
    await has("kept so far then left");

    // it can't start
    fs.rmSync(keyFile);
    await js(`button.click()`);
    assert.ok(await toast("No Gemini key"));
    await off("no key");
    await js(`navigator.mediaDevices.getUserMedia = async () => { throw new DOMException("", "NotAllowedError"); }; button.click()`);
    assert.ok(await toast("mic isn't allowed"));
    await off("not allowed");
    assert.ok(!output.includes(KEY));
  } finally {
    nvim.kill("SIGKILL");
    if (page?.chrome.kill()) await once(page.chrome, "exit");
  }
});
