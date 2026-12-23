// The real server.js on a free port, with its own home, state and runtime folders, stand-ins for tmux,
// workmux and ps first on its PATH, and fake Neovims that answer every call with their chat list (one test runs a real one).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const ROOT = path.join(import.meta.dirname, "..");
const skip = !fs.existsSync(path.join(ROOT, "node_modules")) && "run npm install first";
const PID = 4194999; // over Linux's highest pid: no real process has it
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ac-"));
const file = (name) => path.join(dir, name);
const servers = [];
let child, port, cli;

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
  const nvim = spawn("nvim", ["--headless", "--clean", "--cmd", `lua ${init}`], { cwd, env: { ...process.env, XDG_RUNTIME_DIR: file("run") }, stdio: "ignore" });
  while (!fs.existsSync(file(`run/nvim.${nvim.pid}.0`))) await new Promise((r) => setTimeout(r, 50));
  return nvim;
}

before(async () => {
  if (skip) return;
  for (const d of ["bin", "home", "run", "state/agent-console"]) fs.mkdirSync(file(d), { recursive: true });
  const stub = (name, body) => fs.writeFileSync(file(`bin/${name}`), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  cli = spawn("sleep", ["60"]); // stands for a CLI, in tmux with session s2
  stub("ps", `[ -e "${file("ps-down")}" ] && exit 1\nprintf '10 1 tmux: server\\n${PID} 10 claude\\n${cli.pid} 10 claude\\n'`);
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
  await fakeNvim(11, []);
  await fakeNvim(12, [], { result: "ok", occupied: "Claude Code is still working" });
  await fakeNvim(22, [{ bufnr: 5, sessionId: "s1", working: false }]);
  const probe = net.createServer();
  await listen(probe, 0);
  port = probe.address().port;
  await new Promise((r) => probe.close(r));
  const env = { ...process.env, PORT: port, HOME: file("home"), XDG_STATE_HOME: file("state"), XDG_RUNTIME_DIR: file("run"), PATH: `${file("bin")}:${process.env.PATH}` };
  child = spawn(process.execPath, ["server.js"], { cwd: ROOT, env, stdio: ["ignore", "pipe", "inherit"] });
  await once(child.stdout, "data"); // it listens
});

after(async () => {
  if (child && child.exitCode === null) {
    child.kill();
    await once(child, "exit");
  }
  cli?.kill();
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
    ["tmux-down", "no server running on /tmp/tmux-1000/default", [undefined, undefined]], // passed on to the (fake) Neovim
    ["tmux-down", "error connecting to /tmp/tmux-1000/default (No such file or directory)", [undefined, undefined]],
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
  assert.equal(cli.signalCode, null);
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
    chat({ title = "unsent text" }, "a draft")`));
  try {
    const chats = (await api("agents")).filter((a) => a.pid === String(nvim.pid));
    assert.deepEqual(Object.fromEntries(chats.map((c) => [c.title, c.empty])), { new: true, "new, no split": true, sent: false, loading: false, loaded: false, "unsent text": false });
  } finally {
    nvim.kill("SIGKILL");
  }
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
